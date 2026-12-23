import { and, eq, gt, isNotNull, like, lt, sql } from 'drizzle-orm'
import { confirmRefund, confirmSettlement, ingestWebhook, isChargeFailedError, type LedgerSeam, type PaymentProvider } from '@openprim/billing'
import {
  paypalCaptureId, type PaypalCaptureResult, paypalEventRefund, type PaypalListedRefund, paypalOrderId, type PaypalProvider, paypalRefundReference, type PaypalWebhookEvent,
} from '@openprim/billing/paypal'
import type { FulfillmentPorts, FulfillmentResult } from '@openprim/commerce-fulfillment'
import {
  failOrder, getOrderById, isOrderIdempotencyConflictError, lineRefundStates, markPaid, order, type Order, OrderNotFoundError, type OrderStatus, OrderValidationError, refundIntent,
} from '@openprim/commerce-orders'
import { executeRefund, MADE_ELSEWHERE, recordRefund, type RefundLine } from '@openprim/commerce-orders/returns'
import type { Querier, TransactionalDatabase } from '@openprim/db'
import { appendEntry, type LedgerSchema } from '@openprim/ledger'
import { buildChargeKey, parseOrderId } from '../charge-key.js'
import { CheckoutRequestConflictError } from '../errors.js'
import { RefundOpenError } from '../refund-open.js'
import { startCheckoutWith } from '../start.js'
import type { CheckoutInput } from '../types.js'
import { checkoutPayment, type PaymentsDbSchema } from './schema.js'

export { checkoutPayment, paymentsDbSchema, type PaymentsDbSchema, paymentsSchema, pushPaymentsSchema } from './schema.js'

export type PaypalCheckoutSetup<S extends PaymentsDbSchema = PaymentsDbSchema> = {
  db: TransactionalDatabase<S>
  payments: PaypalProvider
  /**
   * Delivers the lines of the order it gets. It is called again after a failure and may run twice at once, so it must not deliver
   * a line twice. `(order) => fulfillOrder(ports, order, { automatic: true })` does all of that.
   */
  deliver: (order: Order) => Promise<FulfillmentResult | void>
  /** Your page that PayPal sends the buyer back to. It gets `?order=` with the order's ID. */
  returnUrl: string
  /** Your page for a buyer who doesn't pay. */
  cancelUrl: string
  /**
   * Gets everything a person should know, once each. The same text stays in `checkout_payment.note`. Default: `console.error`, which
   * also gets the message when your function fails.
   */
  report?: (message: string, error?: unknown) => void | Promise<void>
}

/** Who does it: what your sign-in returns. */
export type CheckoutUser = { userId: string; capabilities: Iterable<string> }

/** Show the buyer this status. With a `clientSecret`, send them there to approve the payment. */
export type CheckoutPaymentState = { status: OrderStatus; clientSecret?: string }

type Db = TransactionalDatabase<PaymentsDbSchema>
type Reading = PaypalCaptureResult | { kind: 'failed' } | null

/** Only a refund that was asked for through `refund` has this mark, and only one with the mark is ever sent. */
const ASKED = 'checkout-refund:'
/** The permission that `refund` and `markDelivered` need. */
const MANAGE = 'orders.manage'
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
/** As long as `executeRefund` sends a refund again. */
const RESEND = 23 * 60 * MINUTE
/** Somebody else said what became of the delivery. */
const DELIVERED: ReadonlySet<OrderStatus> = new Set(['fulfilled', 'completed', 'unfulfillable'])
const ORDER_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/** The order, when it is paid with PayPal. */
const paidHere = (orderId: string) => and(eq(checkoutPayment.orderId, orderId), eq(checkoutPayment.provider, 'paypal'))

/** The order's ID as PostgreSQL writes it, if this user may change the order. For anyone else it doesn't exist. */
function orderFor(user: CheckoutUser, orderId: string): string {
  if (![...user.capabilities].includes(MANAGE) || !ORDER_ID.test(orderId)) throw new OrderNotFoundError(orderId)
  if (typeof user.userId !== 'string' || !user.userId.trim()) throw new OrderValidationError('userId')
  return orderId.toLowerCase()
}

const ledger: LedgerSeam = { appendEntry: (db, entry) => appendEntry(db as unknown as Querier<LedgerSchema>, entry) }

/**
 * Takes PayPal payments for the orders of this package. Every call reads what PayPal has and brings the order, the ledger and the
 * delivery in line with it, so calls may be repeated, run at the same time or stop halfway.
 */
export function paypalCheckout<S extends PaymentsDbSchema>(setup: PaypalCheckoutSetup<S>) {
  const { payments, deliver, cancelUrl, report = console.error } = setup
  const db = setup.db as unknown as Db
  const returnUrl = new URL(setup.returnUrl)

  const provider: PaymentProvider = {
    provider: 'paypal',
    emitsInvoiceOnCharge: false,
    async charge(request) {
      const orderId = parseOrderId(request.chargeKey)
      const back = new URL(returnUrl)
      back.searchParams.set('order', orderId)
      const ask = () => payments.charge({ ...request, paypal: { returnUrl: back.href, cancelUrl } })
      // The same key gets the same PayPal order, so a lost answer can be asked for again.
      const result = await ask().catch(ask)
      if (result.kind !== 'requires_client_action') throw new Error(`PayPal did not ask the buyer of order ${orderId} for an approval`)
      await db.update(checkoutPayment).set({ paymentId: result.providerRef }).where(eq(checkoutPayment.orderId, orderId))
      return result
    },
    refund: (request) => payments.refund(request),
    reconcileRefund: (request) => payments.reconcileRefund(request),
    async parseWebhook(raw, headers) {
      const event = await payments.parseWebhook(raw, headers)
      // The payment of a subscription is not from this checkout, so it is not booked here.
      return event.kind === 'other' ? event : { eventId: event.eventId, kind: 'other', raw: null }
    },
  }
  const startDeps = {
    db, provider, ledger,
    // PayPal makes one order per key, so nothing has to stop a second request.
    intentStore: { claimIntent: async () => 'won' as const, recordProviderRef: async () => {}, markIntentSettled: async () => {}, listUnsettledIntents: async () => [] },
    // Only a payment that needs no approval is delivered there, and PayPal has none.
    fulfillment: {} as FulfillmentPorts,
  }

  /** Makes the order and gives the page where the buyer approves the payment. Repeat it with the same `idempotencyKey`. */
  async function start(input: CheckoutInput): Promise<{ orderId: string } & CheckoutPaymentState> {
    const started = await startCheckoutWith(startDeps, input, async (tx, orderId, isNew) => {
      if (isNew) await tx.insert(checkoutPayment).values({ orderId, provider: 'paypal' })
      // Another provider already has the order, and the buyer may have paid there.
      else if ((await tx.select().from(checkoutPayment).where(paidHere(orderId))).length === 0) throw new CheckoutRequestConflictError()
    })
    const { orderId, clientSecret } = started
    if (clientSecret) return { orderId, status: 'charging', clientSecret }
    // The buyer was here before. When PayPal's answer got lost that time, ask again.
    const [open] = await db.select({ paymentId: checkoutPayment.paymentId, status: order.status, total: order.total, currency: order.currency })
      .from(checkoutPayment).innerJoin(order, eq(order.id, checkoutPayment.orderId)).where(eq(order.id, orderId))
    if (open?.status === 'charging' && !open.paymentId) {
      await provider.charge({ chargeKey: buildChargeKey(orderId), amount: Number(open.total), currency: open.currency })
    }
    return { orderId, ...(await finish(orderId) ?? { status: 'charging' }) }
  }

  /** Call it on the return page. It takes the money, marks the order paid and delivers it. Null when the order isn't one of these. */
  async function finish(given: string): Promise<CheckoutPaymentState | null> {
    if (!ORDER_ID.test(given)) return null
    const orderId = given.toLowerCase()
    try {
      return (await sync(orderId))?.state ?? null
    } catch (error) {
      await tell(orderId, unchecked(orderId, error), error)
      const [now] = await db.select({ status: order.status }).from(order).where(eq(order.id, orderId))
      return now ?? null
    }
  }

  /** Your webhook route for PayPal. PayPal sends an event again after any answer that isn't 2xx. */
  const webhook = (request: Request): Promise<Response> => ingestWebhook(request, {
    provider, ledger, db,
    // Every event only starts a new look at PayPal, so a repeated one does no harm.
    dedupStore: { claim: async () => 'won', markProcessed: async () => {} },
    dispatch: async (event) => {
      const [paymentId, captureId] = [paypalOrderId(event), paypalCaptureId(event)]
      if (!paymentId && !captureId) return
      const [known] = await db.select({ orderId: checkoutPayment.orderId }).from(checkoutPayment)
        .where(and(eq(checkoutPayment.provider, 'paypal'), paymentId ? eq(checkoutPayment.paymentId, paymentId) : eq(checkoutPayment.captureId, captureId!)))
      if (!known) return
      const { orderId } = known
      const type = event.kind === 'other' ? (event.raw as PaypalWebhookEvent).event_type : ''
      if (type === 'PAYMENT.CAPTURE.REVERSED') await db.update(checkoutPayment).set({ reversed: true }).where(eq(checkoutPayment.orderId, orderId))
      let now: Awaited<ReturnType<typeof sync>>
      try {
        // The event brings the refund along, because PayPal's order may not list it yet.
        const made = paypalEventRefund(event) ?? undefined
        now = await sync(orderId, made)
        if (!now?.money && (type === 'PAYMENT.CAPTURE.COMPLETED' || (type === 'PAYMENT.CAPTURE.REFUNDED' && !made))) throw new Error('its order does not show the money yet')
      } catch (error) {
        await tell(orderId, unchecked(orderId, error), error)
        throw error
      }
      if (now?.undelivered) throw now.undelivered
    },
  })

  /**
   * Run it every few minutes. It finishes payments, deliveries and refunds that stayed open, and gives up on an order that nobody
   * paid for a day. It takes up to `limit` orders, the ones it looked at longest ago first, and returns how many it took. An order
   * that is open for more than four hours gets its turn once an hour.
   */
  async function finishOpen({ limit = 100 }: { limit?: number } = {}): Promise<number> {
    let taken = 0
    for (; taken < limit; taken += 1) {
      const orderId = await takeNext()
      if (!orderId) break
      try {
        const now = await sync(orderId)
        if (now) await sendAgain(orderId, now.held)
      } catch (error) {
        await tell(orderId, unchecked(orderId, error), error).catch(() => say(unchecked(orderId, error), error))
      }
    }
    return taken
  }

  /** Two runs at once take different orders. One that is cut off has taken no order that it did not get to. */
  async function takeNext(): Promise<string | undefined> {
    const found = await db.execute(sql`
      UPDATE checkout_payment SET checked_at = now() WHERE order_id = (
        SELECT order_id FROM checkout_payment
        WHERE provider = 'paypal' AND checked_at < now() - CASE WHEN created_at < now() - interval '4 hours' THEN interval '1 hour' ELSE interval '4 minutes' END AND order_id IN (
          SELECT order_id FROM checkout_payment WHERE NOT done UNION SELECT order_id FROM refund_intent WHERE status = 'pending')
        ORDER BY checked_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING order_id`)
    const [row] = (Array.isArray(found) ? found : (found as { rows: unknown[] }).rows) as Array<{ order_id: string }>
    return row?.order_id
  }

  /** Sends the refunds that PayPal doesn't have yet. A new one may still be on its way. */
  async function sendAgain(orderId: string, held: ReadonlySet<string>): Promise<void> {
    const asked = await db.select().from(refundIntent).where(and(
      eq(refundIntent.orderId, orderId), eq(refundIntent.status, 'pending'), like(refundIntent.operationId, `${ASKED}%`),
      lt(refundIntent.createdAt, new Date(Date.now() - 5 * MINUTE)), gt(refundIntent.createdAt, new Date(Date.now() - RESEND))))
    for (const { lines, operationId } of asked) {
      const again = Object.entries(lines ?? {}).map(([orderLineId, { qty, amount }]) => ({ orderLineId, qty, amount: BigInt(amount) }))
      await send(orderId, again, operationId!, held).catch((error: unknown) => {
        // PayPal refused it for good. The next run sees that, and says so.
        if ((error as { code?: unknown } | null)?.code !== 'REFUND_FAILED') throw error
      })
    }
  }

  /**
   * Sends money back. `user` needs the permission `orders.manage`; for anyone else the order doesn't exist. Use one
   * `operationId` for each refund you want, so a repeated call pays once. `pending` means that PayPal finishes it later.
   *
   * After a `RefundOpenError` the refund is saved and gets finished by itself, so nobody should refund it at PayPal too.
   * Every other error means that no money was sent.
   */
  async function refund(user: CheckoutUser, given: string, lines: RefundLine[], operationId: string): Promise<{ kind: 'refunded' | 'pending' }> {
    const orderId = orderFor(user, given)
    if (typeof operationId !== 'string' || !operationId.trim()) throw new OrderValidationError('operationId')
    const operation = ASKED + operationId
    try {
      // First see what went back at PayPal already, so nobody gets more than they paid.
      const found = await lookAndTell(orderId)
      if (!found) throw new OrderNotFoundError(orderId)
      // Whatever happens from here on, the timer looks at the order again. A repeated call changes nothing about who asked first.
      await db.update(checkoutPayment).set({ done: false, refundedBy: sql`CASE
        WHEN EXISTS (SELECT 1 FROM refund_intent WHERE refund_intent.order_id = ${orderId}::uuid AND refund_intent.operation_id = ${operation}) THEN ${checkoutPayment.refundedBy}
        ELSE ${checkoutPayment.refundedBy} || jsonb_build_object(${operationId}::text, ${user.userId}::text) END` }).where(eq(checkoutPayment.orderId, orderId))
      return await send(orderId, lines, operation, found.held)
    } catch (error) {
      // The ID belongs to another refund, so nothing was sent for this one.
      if (isOrderIdempotencyConflictError(error)) throw error
      const saved = db.select({ status: refundIntent.status }).from(refundIntent)
        .where(and(eq(refundIntent.orderId, orderId), eq(refundIntent.operationId, operation)))
      const open = await saved.then(([row]) => row !== undefined && row.status !== 'failed', () => true)
      if (open) throw new RefundOpenError({ orderId, operationId }, error)
      throw error
    }
  }

  /**
   * You decided what the buyer still gets, after money went back before the delivery. Nothing of this order is delivered by itself
   * any more. `user` needs the permission `orders.manage`.
   */
  async function markDelivered(user: CheckoutUser, given: string): Promise<void> {
    const orderId = orderFor(user, given)
    const paid = await db.update(checkoutPayment).set({ delivered: true, done: false })
      .where(and(paidHere(orderId), isNotNull(checkoutPayment.captureId))).returning({ orderId: checkoutPayment.orderId })
    if (paid.length === 0) throw new OrderNotFoundError(orderId)
    await finish(orderId)
  }

  async function send(orderId: string, lines: RefundLine[], operationId: string, held: ReadonlySet<string>): Promise<{ kind: 'refunded' | 'pending' }> {
    if (!operationId.startsWith(ASKED)) throw new Error(`Refund "${operationId}" of order ${orderId} was not asked for`)
    let made: PaypalListedRefund | undefined
    const before = await executeRefund(db, orderId, lines, async (request) => {
      if (held.has(request.refundId)) return { kind: 'pending' }
      const sent = await payments.refund({ ...request, providerChargeId: request.chargeKey })
      if (sent.kind === 'refunded') {
        made = { id: sent.providerRef, status: 'COMPLETED', amount: sent.amount, currency: sent.currency, reference: await paypalRefundReference(request.refundKey) }
      }
      // `save` marks it as made, in the transaction that books it.
      return { kind: 'pending' }
    }, { isAdmin: true }, { operationId })
    if (before.kind === 'refunded') return { kind: 'refunded' }
    await lookAndTell(orderId, made)
    return { kind: made ? 'refunded' : 'pending' }
  }

  /** Brings the order in line with PayPal and delivers what is owed. */
  async function sync(orderId: string, made?: PaypalListedRefund): Promise<{ state: CheckoutPaymentState; money: boolean; held: ReadonlySet<string>; undelivered?: unknown } | null> {
    const found = await lookAndTell(orderId, made)
    if (!found) return null
    const { state, money, held } = found
    if (found.owed.lines.length === 0) return { state, money, held }
    try {
      const result = await deliver(found.owed)
      const failed = result?.lines.flatMap((line) => line.kind === 'unfulfillable' ? [line.error] : []) ?? []
      if (failed.length > 0) throw new Error(failed.join('; '))
    } catch (error) {
      const failed = `Order ${orderId} is paid, but its delivery failed: ${messageOf(error)}. It is tried again`
      await tell(orderId, [failed, found.note].filter(Boolean).join('. '), error)
      return { state, money, held, undelivered: error }
    }
    const { note } = await save(orderId, found.reading, undefined, found.owed.lines.map((line) => line.id))
    await tell(orderId, note)
    return { state, money, held }
  }

  async function lookAndTell(orderId: string, made?: PaypalListedRefund) {
    const found = await look(orderId, made)
    // With something left to deliver, the delivery decides what there is to say.
    if (found?.owed.lines.length === 0) await tell(orderId, found.note)
    return found
  }

  /** Reads PayPal and saves what it says. It delivers nothing. */
  async function look(orderId: string, made?: PaypalListedRefund) {
    const [row] = await db.select({ paymentId: checkoutPayment.paymentId, status: order.status, total: order.total, currency: order.currency })
      .from(checkoutPayment).innerJoin(order, eq(order.id, checkoutPayment.orderId)).where(paidHere(orderId))
    if (!row) return null
    let reading: Reading = null
    if (row.paymentId) {
      const request = { chargeKey: buildChargeKey(orderId), providerRef: row.paymentId, amount: Number(row.total), currency: row.currency }
      // Only an order that waits for its money gets it. For any other one, see whether it came.
      reading = await (row.status === 'charging' ? payments.captureOrder(request) : payments.readCapture(request)).catch((error: unknown) => {
        if (isChargeFailedError(error)) return { kind: 'failed' as const }
        throw error
      })
    }
    return { ...await save(orderId, reading, made), reading }
  }

  /** One transaction: the order, its refunds and the ledger change together or not at all. */
  const save = (orderId: string, reading: Reading, made?: PaypalListedRefund, delivered: readonly string[] = []) => db.transaction(async (tx) => {
    const [before] = await tx.select().from(order).where(eq(order.id, orderId)).for('update')
    const [own] = await tx.select().from(checkoutPayment).where(eq(checkoutPayment.orderId, orderId)).for('update')
    if (!before || !own) throw new OrderNotFoundError(orderId)
    const chargeKey = buildChargeKey(orderId)
    const notes: string[] = []
    const money = reading?.kind === 'settled' || reading?.kind === 'refunded' ? reading : null
    const lost = before.status === 'failed' || before.status === 'cancelled'
    let refundsOpen = false
    let openElsewhere = false
    /** Our refunds that PayPal has and still works on. */
    const held = new Set<string>()
    let back = 0

    if (money) {
      await confirmSettlement(chargeKey, money, { ledger, db: tx })
      if (before.status === 'charging') await markPaid(tx, orderId, money.providerRef)
    } else if (before.status === 'charging') {
      const abandoned = reading?.kind !== 'pending' && Date.now() - own.createdAt.getTime() > DAY
      if (reading?.kind === 'failed' || abandoned) await failOrder(tx, orderId, `paypal: ${reading?.kind === 'failed' ? 'refused' : 'abandoned'}`)
    }

    // A refund that PayPal just told us about counts, also when its order doesn't list it, or is gone.
    const listed = money?.refunds ?? []
    const refunds = made && !listed.some(({ id }) => id === made.id) ? [...listed, made] : listed
    if (refunds.length > 0) {
      const pending = await tx.select({ id: refundIntent.id, refundKey: refundIntent.refundKey }).from(refundIntent)
        .where(and(eq(refundIntent.orderId, orderId), eq(refundIntent.status, 'pending')))
      const asked = new Map(await Promise.all(pending.map(async ({ id, refundKey }) => [await paypalRefundReference(refundKey), id] as const)))
      for (const refund of refunds) {
        const intentId = refund.reference ? asked.get(refund.reference) : undefined
        if (refund.status === 'FAILED' || refund.status === 'CANCELLED') {
          if (intentId) await tx.update(refundIntent).set({ status: 'failed', updatedAt: new Date() }).where(eq(refundIntent.id, intentId))
          continue
        }
        if (refund.status !== 'COMPLETED') {
          refundsOpen = true
          if (intentId) held.add(intentId)
          else openElsewhere = true
          continue
        }
        back += refund.amount
        // The refunds of an order that was never paid are only in the ledger.
        if (lost) await confirmRefund(`refund:${chargeKey}:${refund.id}`, { chargeKey, amount: refund.amount, currency: refund.currency }, { ledger, db: tx })
        else await recordRefund(tx, { orderId, providerRef: refund.id, amount: BigInt(refund.amount), ...(intentId ? { intentId } : {}) })
      }
    }
    if (money && lost && back < money.amount) {
      notes.push(`Order ${orderId} failed, but PayPal has ${inWords(money.amount - back, money.currency)} for it. Refund it at PayPal, and it gets booked by itself`)
    }

    const refunded = await tx.select().from(refundIntent).where(eq(refundIntent.orderId, orderId))
    let known = lost ? back : 0
    for (const { status, refundKey, resultKey, amount } of refunded) {
      if (status !== 'executed') continue
      known += Number(amount)
      await confirmRefund(resultKey ?? refundKey, { chargeKey, amount: Number(amount), currency: before.currency }, { ledger, db: tx })
    }
    if (money?.kind === 'refunded' && !refundsOpen && known < money.amount) {
      throw new Error(`all of its money went back, but PayPal lists only ${inWords(known, money.currency)}`)
    }
    if (own.reversed) notes.push(`PayPal took back the payment of order ${orderId}. Look at it in PayPal's Resolution Center`)
    for (const { status, seq, lines, operationId } of refunded) {
      const again = refunded.some((later) => later.seq > seq && (later.lines === null || Object.keys(later.lines).some((line) => lines?.[line])))
      if (status === 'failed' && operationId?.startsWith(ASKED) && !again) {
        notes.push(`Refund "${operationId.slice(ASKED.length)}" of order ${orderId} did not go through, and no money was sent. Ask for it again with a new ID`)
      }
    }
    const elsewhere = refunded.filter(({ operationId }) => operationId?.startsWith(MADE_ELSEWHERE)).reduce((sum, { amount }) => sum + Number(amount), 0)
    if (elsewhere > 0) notes.push(`${inWords(elsewhere, before.currency)} of order ${orderId} went back at PayPal and not through the shop. It is booked for the whole order, not for a line`)
    const waiting = refunded.filter(({ status }) => status === 'pending')
    for (const { id, createdAt } of waiting) {
      if (!held.has(id) && Date.now() - createdAt.getTime() > RESEND) {
        notes.push(`Refund ${id} of order ${orderId} is open for a day, and it is not sent any more. Look at the payment at PayPal and end the refund with resolvePendingRefund`)
      }
    }

    const now = await getOrderById(tx, orderId, { isAdmin: true })
    if (!now) throw new OrderNotFoundError(orderId)
    const states = await lineRefundStates(tx, orderId)
    const paid = now.status === 'paid' || now.status === 'partially_refunded'
    const undelivered = paid && !own.delivered ? now.lines.filter((line) => !delivered.includes(line.id)) : []
    // Nobody knows yet which lines a refund is for that PayPal still works on.
    const owed = openElsewhere || own.reversed ? [] : undelivered.filter((line) => states.get(line.id) === 'none')
    // Refunded in part, or by a refund that names no line, or taken back: a person has to say what the buyer still gets.
    const unclear = undelivered.filter((line) => own.reversed || states.get(line.id) === 'partial')
    const undecided = undelivered.some((line) => openElsewhere || states.get(line.id) === 'pending')
    if (unclear.length > 0) notes.push(`Money of order ${orderId} went back before its delivery, so these lines are not delivered by themselves: ${unclear.map((line) => line.id).join(', ')}. Decide what the buyer still gets, then call markDelivered`)

    const nothingLeft = owed.length === 0 && !undecided
    await tx.update(checkoutPayment).set({
      captureId: money?.providerRef ?? own.captureId,
      delivered: own.delivered || DELIVERED.has(now.status) || (paid && nothingLeft && unclear.length === 0),
      done: now.status !== 'charging' && nothingLeft && !refundsOpen && waiting.length === 0,
    }).where(eq(checkoutPayment.orderId, orderId))
    const state: CheckoutPaymentState = {
      status: now.status,
      ...(now.status === 'charging' && reading?.kind === 'requires_client_action' ? { clientSecret: reading.clientSecret } : {}),
    }
    return { state, money: money !== null, held, owed: { ...now, lines: owed }, note: notes.join('. ') || null }
  })

  /** Saves the note and reports it. Calls at the same time wait for each other, so it is reported once. */
  async function tell(orderId: string, note: string | null, error?: unknown): Promise<void> {
    const isNew = await db.transaction(async (tx) => {
      const [row] = await tx.select({ note: checkoutPayment.note }).from(checkoutPayment).where(eq(checkoutPayment.orderId, orderId)).for('update')
      if (!row || row.note === note) return false
      await tx.update(checkoutPayment).set({ note }).where(eq(checkoutPayment.orderId, orderId))
      return true
    })
    if (isNew && note) await say(note, error)
  }

  /** A report that fails stops nothing. */
  async function say(message: string, error?: unknown): Promise<void> {
    try {
      await report(message, ...(error === undefined ? [] : [error]))
    } catch (failure) {
      console.error(message, failure)
    }
  }

  return { start, finish, webhook, finishOpen, refund, markDelivered }
}

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)
const unchecked = (orderId: string, error: unknown) => `Order ${orderId} could not be checked at PayPal: ${messageOf(error)}. It is tried again`

/** 190 and USD are `1.90 USD`. */
function inWords(amount: number, currency: string): string {
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2
  return `${(amount / 10 ** digits).toFixed(digits)} ${currency}`
}
