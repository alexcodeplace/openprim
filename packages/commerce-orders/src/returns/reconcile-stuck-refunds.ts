import { and, eq, lt, sql } from 'drizzle-orm'
import type { TransactionalDatabase } from '@openprim/db'
import { OrderNotChargeableError } from '../errors.js'
import { order, refundIntent, type OrdersSchema } from '../schema.js'
import { assertUuid } from '../types.js'
import { callRefundPort, settleRefundIntentInTx } from './execute-refund.js'
import type { RefundLookup, RefundPort } from './types.js'

const DEFAULT_LIMIT = 100

/** Longer than a refund is sent again, so that none can be under way when it is declared not sent. */
const NOT_SENT_AFTER_MS = 24 * 60 * 60 * 1000

/**
 * An administrator's answer for a refund that stays pending, after looking it up at the provider. `not_sent` frees its amount,
 * and is `too_early` until a day after the refund started. `not_waiting`: the refund has ended before, so nothing was recorded.
 */
export async function resolvePendingRefund(
  db: TransactionalDatabase<OrdersSchema>,
  input: { intentId: string; outcome: { status: 'refunded'; providerRef: string; refundKey?: string } | { status: 'not_sent' } },
): Promise<'resolved' | 'too_early' | 'not_waiting'> {
  const { intentId, outcome } = input
  assertUuid(intentId, 'intentId')
  return db.transaction(async (tx) => {
    const pending = and(eq(refundIntent.id, intentId), eq(refundIntent.status, 'pending'), eq(refundIntent.financeManaged, false))
    const [intent] = await tx.select({ orderId: refundIntent.orderId, createdAt: refundIntent.createdAt }).from(refundIntent).where(pending)
    if (!intent) return 'not_waiting'
    if (outcome.status === 'refunded') {
      const settled = await settleRefundIntentInTx(tx, intentId, intent.orderId, outcome.providerRef, outcome.refundKey ?? null)
      return settled ? 'resolved' : 'not_waiting'
    }
    if (Date.now() - intent.createdAt.getTime() < NOT_SENT_AFTER_MS) return 'too_early'
    const freed = await tx.update(refundIntent).set({ status: 'failed', updatedAt: new Date() }).where(pending).returning({ id: refundIntent.id })
    return freed.length > 0 ? 'resolved' : 'not_waiting'
  })
}

export type RefundSweepFailure = {
  intentId: string
  orderId: string
  error: unknown
}

export type RefundSweepResult = {
  scanned: number
  settled: number
  stillPending: number
  failures: RefundSweepFailure[]
  /** Pass it as `after` to continue behind the refunds of this sweep; null when there are no more. */
  next: string | null
}

/** Settles refunds with an unknown outcome. `lookup` reads those that are too old to send again; without it they stay pending. */
export async function reconcileStuckRefunds(
  db: TransactionalDatabase<OrdersSchema>,
  refund: RefundPort,
  opts?: { olderThan?: Date; limit?: number; after?: string | null; lookup?: RefundLookup },
): Promise<RefundSweepResult> {
  const limit = opts?.limit ?? DEFAULT_LIMIT

  const conditions = [and(eq(refundIntent.status, 'pending'), eq(refundIntent.financeManaged, false))]
  if (opts?.olderThan !== undefined) {
    conditions.push(lt(refundIntent.createdAt, opts.olderThan))
  }
  if (opts?.after) {
    // Compared in the database, whose timestamps are finer than a Date.
    conditions.push(sql`(${refundIntent.createdAt}, ${refundIntent.id}) > (
      SELECT seen.created_at, seen.id FROM refund_intent seen WHERE seen.id = ${opts.after}::uuid)`)
  }

  // Headless core: never write to console for unknown adopters. A caller works
  // through a backlog with `after: next`; sweeping again from the start would
  // meet the refunds that are still pending first.
  const pendingIntents = await db
    .select()
    .from(refundIntent)
    .where(and(...conditions))
    .orderBy(refundIntent.createdAt, refundIntent.id)
    .limit(limit)

  let settled = 0
  let stillPending = 0
  const failures: RefundSweepFailure[] = []

  for (const intent of pendingIntents) {
    try {
      const [orderRow] = await db
        .select({ chargeRef: order.chargeRef, currency: order.currency })
        .from(order)
        .where(eq(order.id, intent.orderId))

      if (!orderRow?.chargeRef) {
        failures.push({
          intentId: intent.id,
          orderId: intent.orderId,
          error: new OrderNotChargeableError(intent.orderId),
        })
        continue
      }

      const res = await callRefundPort(db, { refund, lookup: opts?.lookup }, {
        refundKey: intent.refundKey,
        chargeKey: orderRow.chargeRef,
        refundId: intent.id,
        amount: intent.amount,
        currency: orderRow.currency,
      }, intent.createdAt)

      if (res.kind === 'pending') {
        stillPending++
        continue
      }

      const didSettle = await db.transaction((tx) =>
        settleRefundIntentInTx(tx, intent.id, intent.orderId, res.providerRef, res.refundKey),
      )

      if (didSettle) {
        settled++
      }
    } catch (error) {
      failures.push({ intentId: intent.id, orderId: intent.orderId, error })
    }
  }

  const next = pendingIntents.length === limit ? pendingIntents.at(-1)?.id ?? null : null
  return { scanned: pendingIntents.length, settled, stillPending, failures, next }
}
