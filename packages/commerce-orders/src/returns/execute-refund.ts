import { and, eq, inArray, sql } from 'drizzle-orm'
import { idempotencyKey, type RefundResult } from '@openprim/billing'
import type { PostgresTransaction, TransactionalDatabase } from '@openprim/db'
import {
  OrderIdempotencyConflictError,
  OrderNotChargeableError,
  OrderNotFoundError,
  OrderValidationError,
  RefundExceedsPaidError,
  RefundRefusedError,
} from '../errors.js'
import { BEFORE_REFUND, loadOrderChildren } from '../order-assembly.js'
import { managesOrders } from '../permission.js'
import { order, orderLine, orderStep, refundIntent, type OrdersSchema } from '../schema.js'
import {
  assertUuid,
  type OrderActor,
  type OrderLine,
  type OrderStatus,
} from '../types.js'
import { assertWithinLinePrices } from './refund-limit.js'
import type { RefundLine, RefundLookup, RefundPort } from './types.js'

const REFUNDABLE_STATUSES: ReadonlySet<OrderStatus> = new Set([
  'paid',
  'partially_refunded',
  'fulfilled',
  'completed',
  'unfulfillable',
])

type SqlRow = Record<string, unknown>

function firstRow(res: unknown): SqlRow | undefined {
  const rows = (Array.isArray(res) ? res : (res as { rows?: SqlRow[] }).rows) ?? []
  return rows[0]
}

function sumRefundLines(lines: RefundLine[]): bigint {
  let total = 0n
  for (const line of lines) {
    total += line.amount
  }
  return total
}

export function assertActorMayRefund(
  actor: OrderActor,
  orderLines: OrderLine[],
  lines: RefundLine[],
  orderId: string,
): void {
  const lineById = new Map(orderLines.map((line) => [line.id, line]))

  for (const refundLine of lines) {
    if (!lineById.has(refundLine.orderLineId)) {
      throw new OrderNotFoundError(orderId)
    }
  }

  if (managesOrders(actor)) {
    return
  }

  if (
    typeof actor.vendorId === 'string' &&
    actor.vendorId.length > 0 &&
    lines.every((refundLine) => {
      const line = lineById.get(refundLine.orderLineId)!
      return line.vendorId === actor.vendorId && line.vendorId !== null
    })
  ) {
    return
  }

  throw new OrderNotFoundError(orderId)
}

function assertRefundableStatus(status: OrderStatus, orderId: string): void {
  if (!REFUNDABLE_STATUSES.has(status)) {
    throw new OrderNotChargeableError(orderId)
  }
}

/** The status an order goes back to once none of its refunds count. */
async function statusBeforeRefund<S extends OrdersSchema>(tx: PostgresTransaction<S>, orderId: string): Promise<OrderStatus> {
  const [step] = await tx.select({ result: orderStep.result }).from(orderStep)
    .where(and(eq(orderStep.orderId, orderId), eq(orderStep.stepId, BEFORE_REFUND)))
  return (step?.result as { status?: OrderStatus } | undefined)?.status ?? 'paid'
}

export async function recomputeOrderRefundStatus<S extends OrdersSchema>(
  tx: PostgresTransaction<S>,
  orderId: string,
): Promise<void> {
  // Lock the order row FIRST so concurrent settle tx2s serialize here. Without
  // FOR UPDATE two settles each read SUM(executed) under their own snapshot
  // (neither sees the other's uncommitted intent), both write the same stale
  // 'partially_refunded', and a fully-refunded order stays partial (lost update
  // on the denormalized order.status — money stays correct, the cap reads
  // refund_intent not status, but the status is wrong). Lock → fresh SUM → write
  // is the same MVCC discipline the inventory reserve path uses.
  const orderRes = await tx.execute(sql`
    SELECT total, status
    FROM "order"
    WHERE id = ${orderId}::uuid
    FOR UPDATE
  `)
  const orderRow = firstRow(orderRes)
  if (!orderRow) {
    return
  }

  const sumRes = await tx.execute(sql`
    SELECT COALESCE(SUM(amount), 0) AS refunded
    FROM refund_intent
    WHERE order_id = ${orderId}::uuid
      AND status = 'executed'
  `)
  const sumRow = firstRow(sumRes)
  const refunded = BigInt(String(sumRow?.refunded ?? 0))
  const total = BigInt(String(orderRow.total))

  const before = String(orderRow.status) as OrderStatus
  const counted = before === 'refunded' || before === 'partially_refunded'
  if (refunded === 0n && !counted) return
  if (!counted && before !== 'paid') {
    await tx.insert(orderStep).values({ orderId, stepId: BEFORE_REFUND, result: { status: before } })
      .onConflictDoUpdate({ target: [orderStep.orderId, orderStep.stepId], set: { result: { status: before } } })
  }
  // More than the total when a refund that was made elsewhere came on top.
  const newStatus: OrderStatus = refunded === 0n ? await statusBeforeRefund(tx, orderId) : refunded >= total ? 'refunded' : 'partially_refunded'
  const now = new Date()

  await tx
    .update(order)
    .set({ status: newStatus, updatedAt: now })
    .where(eq(order.id, orderId))
}

/** The `operationId` of a refund that nobody asked for with `executeRefund` starts with this. */
export const MADE_ELSEWHERE = 'made-elsewhere:'

export type ClaimedRefundIntent = {
  intentId: string
  seq: number
  refundKey: string
  chargeRef: string
  thisRefund: bigint
  /** Set when this request was already refunded, so the provider must not be called again. */
  providerRef?: string
  /** The key the provider's result carried, which the caller may have booked the refund under. */
  resultKey?: string | null
  claimedAt: Date
}

type Coverage = NonNullable<typeof refundIntent.$inferSelect['lines']>

type RefundClaimRequest = {
  covered: Coverage
  operationId?: string | undefined
  vendorId?: string | undefined
}

/** The quantity and amount per order line; the same line listed twice adds up. */
function coverage(lines: RefundLine[]): Coverage {
  const covered: Coverage = {}
  for (const { orderLineId, qty, amount } of lines) {
    const before = covered[orderLineId]
    covered[orderLineId] = {
      qty: (before?.qty ?? 0) + (Number.isSafeInteger(qty) && qty > 0 ? qty : 0),
      amount: (BigInt(before?.amount ?? '0') + amount).toString(),
    }
  }
  return covered
}

function sameCoverage(stored: Coverage, asked: Coverage): boolean {
  const ids = Object.keys(asked)
  return ids.length === Object.keys(stored).length
    && ids.every((id) => stored[id]?.amount === asked[id]?.amount && stored[id]?.qty === asked[id]?.qty)
}

/**
 * The earlier refund this request repeats, or undefined. An operation id names it exactly. Without one, a refund of the same
 * lines whose outcome is still unknown counts as the same request, so a retry after a timeout keeps the provider's key.
 */
async function findRepeatedRefund<S extends OrdersSchema>(
  tx: PostgresTransaction<S>,
  orderId: string,
  thisRefund: bigint,
  request: RefundClaimRequest,
): Promise<typeof refundIntent.$inferSelect | undefined> {
  if (request.operationId !== undefined) {
    const [named] = await tx.select().from(refundIntent)
      .where(and(eq(refundIntent.orderId, orderId), eq(refundIntent.operationId, request.operationId)))
    if (named && (named.status === 'failed' || named.lines === null || !sameCoverage(named.lines, request.covered))) {
      throw new OrderIdempotencyConflictError({ idempotencyKey: request.operationId })
    }
    return named
  }
  const pending = await tx.select().from(refundIntent)
    .where(and(eq(refundIntent.orderId, orderId), eq(refundIntent.status, 'pending'), eq(refundIntent.financeManaged, false)))
    .orderBy(refundIntent.seq)
  return pending.find((intent) => intent.operationId === null && (intent.lines === null
    ? request.vendorId === undefined && intent.amount === thisRefund
    : sameCoverage(intent.lines, request.covered)))
}

/**
 * Nobody may give back more on a line than the buyer can have paid for it, across all refunds of the order. A vendor who shares
 * the order with others gets a closer limit: what was paid for their lines, or their share by value when the lines do not know
 * that. Shipping is not in it, because it is not their money.
 */
async function assertWithinLines<S extends OrdersSchema>(
  tx: PostgresTransaction<S>,
  orderId: string,
  money: { subtotal: bigint; tax: bigint; shipping: bigint; total: bigint },
  covered: Coverage,
  request: { vendorId?: string | undefined; endsOrder: boolean },
): Promise<void> {
  const { vendorId } = request
  const lines = await tx.select({
    id: orderLine.id, vendorId: orderLine.vendorId, qty: orderLine.qty, lineTotal: orderLine.lineTotal, paidMinor: orderLine.paidMinor,
  }).from(orderLine).where(eq(orderLine.orderId, orderId))
  const exact = lines.every((line) => line.paidMinor !== null)
  const paidFor = (some: typeof lines) => some.reduce((sum, line) => sum + (line.paidMinor ?? 0n), 0n)
  const earlier = await tx.select({ amount: refundIntent.amount, lines: refundIntent.lines }).from(refundIntent)
    .where(and(eq(refundIntent.orderId, orderId), inArray(refundIntent.status, ['pending', 'executed'])))
  // Once everything goes back it does not matter which line it is written on: nothing is left to refund.
  if (!request.endsOrder) {
    assertWithinLinePrices({
      orderId, lines, extras: exact ? money.total - paidFor(lines) : money.tax + money.shipping,
      refunded: (lineId) => earlier.reduce((sum, intent) => sum + BigInt(intent.lines?.[lineId]?.amount ?? '0'), 0n),
      requested: (lineId) => BigInt(covered[lineId]?.amount ?? '0'),
    })
  }
  if (vendorId === undefined || lines.every((line) => line.vendorId === vendorId)) return

  const goods = money.total - money.shipping
  // Order-level tax and discount are shared out by line value, rounded up to a whole minor unit.
  const share = (some: typeof lines) => {
    if (exact) return paidFor(some)
    const value = some.reduce((sum, line) => sum + line.lineTotal, 0n)
    return money.subtotal === 0n ? 0n : (value * goods + money.subtotal - 1n) / money.subtotal
  }
  // A refund without line amounts may have covered any line, so all of it counts.
  const refunded = (lineIds: string[]) => earlier.reduce((sum, intent) => sum + (intent.lines === null ? intent.amount
    : lineIds.reduce((part, lineId) => part + BigInt(intent.lines?.[lineId]?.amount ?? '0'), 0n)), 0n)
  const assertCovered = (some: typeof lines, requested: bigint) => {
    const [paid, prior] = [share(some), refunded(some.map((line) => line.id))]
    if (prior + requested > paid) throw new RefundExceedsPaidError({ orderId, requested, alreadyRefunded: prior, paid })
  }
  // Checked for all lines together too, because every single share is rounded up.
  const own = lines.filter((line) => line.vendorId === vendorId)
  assertCovered(own, Object.values(covered).reduce((sum, { amount }) => sum + BigInt(amount), 0n))
  for (const [lineId, { amount }] of Object.entries(covered)) {
    const line = lines.find((candidate) => candidate.id === lineId)
    if (!line) throw new OrderNotFoundError(orderId)
    assertCovered([line], BigInt(amount))
  }
}

export async function claimRefundIntentInTx<S extends OrdersSchema>(
  tx: PostgresTransaction<S>,
  orderId: string,
  thisRefund: bigint,
  request?: RefundClaimRequest,
): Promise<ClaimedRefundIntent> {
  const orderRes = await tx.execute(sql`
    SELECT total, subtotal, tax, shipping, charge_ref
    FROM "order"
    WHERE id = ${orderId}::uuid
    FOR UPDATE
  `)
  const orderRow = firstRow(orderRes)
  if (!orderRow) {
    throw new OrderNotFoundError(orderId)
  }

  const chargeRef = orderRow.charge_ref
  if (chargeRef === null || chargeRef === undefined || String(chargeRef).length === 0) {
    throw new OrderNotChargeableError(orderId)
  }

  if (request) {
    const repeated = await findRepeatedRefund(tx, orderId, thisRefund, request)
    if (repeated) {
      return {
        intentId: repeated.id,
        seq: repeated.seq,
        refundKey: repeated.refundKey,
        chargeRef: String(chargeRef),
        thisRefund,
        claimedAt: repeated.createdAt,
        ...(repeated.status === 'executed' && repeated.providerRef !== null
          ? { providerRef: repeated.providerRef, resultKey: repeated.resultKey } : {}),
      }
    }
  }

  const amountPaid = BigInt(String(orderRow.total))

  const priorRes = await tx.execute(sql`
    SELECT COALESCE(SUM(amount), 0) AS prior
    FROM refund_intent
    WHERE order_id = ${orderId}::uuid
      AND status IN ('pending', 'executed')
  `)
  const priorRow = firstRow(priorRes)
  const prior = BigInt(String(priorRow?.prior ?? 0))

  if (prior + thisRefund > amountPaid) {
    throw new RefundExceedsPaidError({
      orderId,
      requested: thisRefund,
      alreadyRefunded: prior,
      paid: amountPaid,
    })
  }

  if (request) {
    const amount = (column: 'subtotal' | 'tax' | 'shipping') => BigInt(String(orderRow[column]))
    await assertWithinLines(tx, orderId, { subtotal: amount('subtotal'), tax: amount('tax'), shipping: amount('shipping'), total: amountPaid },
      request.covered, { vendorId: request.vendorId, endsOrder: prior + thisRefund === amountPaid })
  }

  const seqRes = await tx.execute(sql`
    SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq
    FROM refund_intent
    WHERE order_id = ${orderId}::uuid
  `)
  const seqRow = firstRow(seqRes)
  const seq = Number(seqRow?.next_seq ?? 1)

  const intentId = crypto.randomUUID()
  const refundKey = `refund:${intentId}`
  const now = new Date()

  await tx.insert(refundIntent).values({
    id: intentId,
    orderId,
    seq,
    amount: thisRefund,
    status: 'pending',
    refundKey,
    lines: request?.covered ?? null,
    operationId: request?.operationId ?? null,
    createdAt: now,
    updatedAt: now,
  })

  return {
    intentId,
    seq,
    refundKey,
    chargeRef: String(chargeRef),
    thisRefund,
    claimedAt: now,
  }
}

export async function settleRefundIntentInTx<S extends OrdersSchema>(
  tx: PostgresTransaction<S>,
  intentId: string,
  orderId: string,
  providerRef: string,
  resultKey: string | null = null,
): Promise<boolean> {
  // The order first, like everybody who changes its refunds, so that two of them cannot wait for each other.
  await tx.select({ id: order.id }).from(order).where(eq(order.id, orderId)).for('update')
  const pending = and(eq(refundIntent.id, intentId), eq(refundIntent.orderId, orderId), eq(refundIntent.status, 'pending'))
  const [asked] = await tx.select({ id: refundIntent.id }).from(refundIntent).where(pending).for('update')
  if (!asked) {
    return false
  }

  // The provider's message can come before its answer. Then this refund was saved as one that was made elsewhere.
  const [told] = await tx.delete(refundIntent)
    .where(and(eq(refundIntent.orderId, orderId), eq(refundIntent.providerRef, providerRef), eq(refundIntent.operationId, `${MADE_ELSEWHERE}${providerRef}`)))
    .returning({ refundKey: refundIntent.refundKey, status: refundIntent.status })
  await tx
    .update(refundIntent)
    .set({ status: told?.status === 'failed' ? 'failed' : 'executed', providerRef, resultKey: resultKey ?? told?.refundKey ?? null, updatedAt: new Date() })
    .where(pending)

  await recomputeOrderRefundStatus(tx, orderId)
  return true
}

/** @openprim/billing's RefundFailedError and RefundRefusedError: the provider refused for good. Timeouts and unknown answers never carry this code. */
const refusedForGood = (error: unknown) => (error as { code?: unknown } | null | undefined)?.code === 'REFUND_FAILED'

/** Stripe keeps an idempotency key for at least 24 hours. After that, sending again could refund twice. */
const RESEND_WINDOW_MS = 23 * 60 * 60 * 1000

/**
 * Asks the provider: sends a recent refund, and only looks up an older one. A refund it refused for good stops counting
 * against what may still be refunded.
 */
export async function callRefundPort(
  db: TransactionalDatabase<OrdersSchema>,
  ports: { refund: RefundPort; lookup?: RefundLookup | undefined },
  request: Parameters<RefundPort>[0],
  claimedAt: Date,
): Promise<RefundResult> {
  try {
    if (Date.now() - claimedAt.getTime() < RESEND_WINDOW_MS) return await ports.refund(request)
    const found = await ports.lookup?.reconcileRefund({
      providerChargeId: request.chargeKey, chargeKey: request.chargeKey, refundKey: request.refundKey,
      amountMinor: request.amount, currency: request.currency,
    })
    if (found?.kind === 'definite_failure') throw new RefundRefusedError({ intentId: request.refundId, status: found.code })
    if (found?.kind !== 'confirmed') return { kind: 'pending' }
    return {
      kind: 'refunded', refundKey: found.refundKey ?? request.refundKey, chargeKey: request.chargeKey,
      providerRef: found.providerRefundId, amount: found.amountMinor, currency: found.currency,
      providerChargeId: request.chargeKey,
    }
  } catch (error) {
    if (refusedForGood(error)) {
      await db.update(refundIntent).set({ status: 'failed', updatedAt: new Date() })
        .where(and(eq(refundIntent.id, request.refundId), eq(refundIntent.status, 'pending')))
    }
    throw error
  }
}

/**
 * Refunds order lines through the provider. Pass `operationId`, one per refund the user asked for, so that repeating the call
 * returns the first result. Without it, only a repeat made while the first outcome is unknown is recognised.
 *
 * An unknown outcome from almost a day ago or more is not sent again. Pass the payment provider as `lookup` to settle it by
 * reading it then; without it the result stays `pending`. `resolvePendingRefund` ends one that the provider does not know.
 * With `lookup`, an amount that the provider can never send is refused before the refund is saved, too.
 *
 * Each line has a limit: what the buyer paid for it, and shipping as far as other lines did not use it. Lines saved without
 * `paidMinor` have a looser one: their own price, and the order's tax and shipping as far as other lines did not use them. Put
 * shipping on any line. The refund that gives back the last of the order may be on any line too.
 */
export async function executeRefund(
  db: TransactionalDatabase<OrdersSchema>,
  actor: OrderActor,
  orderId: string,
  lines: RefundLine[],
  refund: RefundPort,
  options: { operationId?: string; lookup?: RefundLookup } = {},
): Promise<RefundResult> {
  assertUuid(orderId, 'orderId')
  const { operationId } = options
  if (operationId !== undefined && (typeof operationId !== 'string' || operationId.trim() === '' || operationId.length > 200)) {
    throw new OrderValidationError('operationId')
  }

  if (lines.length === 0) {
    throw new OrderValidationError('lines')
  }

  for (const line of lines) {
    assertUuid(line.orderLineId, 'orderLineId')
  }

  const [orderRow] = await db.select().from(order).where(eq(order.id, orderId))
  if (!orderRow) {
    throw new OrderNotFoundError(orderId)
  }

  const { lines: orderLines } = await loadOrderChildren(db, orderId)
  assertActorMayRefund(actor, orderLines, lines, orderId)
  if (orderRow.financeManaged) throw new OrderValidationError('finance')
  const [known] = operationId === undefined ? [] : await db.select({ id: refundIntent.id }).from(refundIntent)
    .where(and(eq(refundIntent.orderId, orderId), eq(refundIntent.operationId, operationId)))
  // A repeated full refund finds the order refunded already.
  if (!known) assertRefundableStatus(orderRow.status, orderId)

  // Per-line positive lower bound (PRE-tx1). A negative/zero line amount poisons
  // the M8 over-refund cap: the cap SUMs refund_intent.amount, so a -60 intent
  // claimed at full cap lets a later +60 over-refund past `paid`. The Σ safe-int
  // assert below cannot catch it — [{100n},{-40n}] sums positive yet carries a
  // malformed negative line. Reject EACH line here, before any tx/claim, so no
  // refund_intent row is ever written for a non-positive amount. DB-side
  // CHECK (amount > 0) is defense-in-depth; this code guard is the primary floor.
  for (const line of lines) {
    if (line.amount <= 0n) {
      throw new OrderValidationError('amount')
    }
  }

  const thisRefund = sumRefundLines(lines)
  // Before it is saved, because a refund that the provider can never send would stay open.
  if (!known) options.lookup?.checkAmount?.(thisRefund, orderRow.currency)

  const claimed = await db.transaction((tx) => claimRefundIntentInTx(tx, orderId, thisRefund, {
    covered: coverage(lines),
    operationId,
    vendorId: managesOrders(actor) ? undefined : actor.vendorId,
  }))
  if (claimed.providerRef !== undefined) {
    // The payment's ID completes the keys when the webhook's one is saved. Earlier versions and other providers save another one.
    const knowsAllKeys = claimed.resultKey?.endsWith(`:${claimed.providerRef}`) === true
      && claimed.resultKey !== idempotencyKey(['refund', claimed.chargeRef, claimed.providerRef])
    return {
      kind: 'refunded',
      refundKey: claimed.resultKey ?? claimed.refundKey,
      chargeKey: claimed.chargeRef,
      providerRef: claimed.providerRef,
      amount: thisRefund,
      currency: orderRow.currency,
      ...(knowsAllKeys ? { providerChargeId: claimed.chargeRef } : {}),
    }
  }

  const res = await callRefundPort(db, { refund, lookup: options.lookup }, {
    refundKey: claimed.refundKey,
    chargeKey: claimed.chargeRef,
    refundId: claimed.intentId,
    amount: thisRefund,
    currency: orderRow.currency,
  }, claimed.claimedAt)

  if (res.kind === 'refunded') {
    await db.transaction((tx) =>
      settleRefundIntentInTx(tx, claimed.intentId, orderId, res.providerRef, res.refundKey),
    )
  }

  return res
}
