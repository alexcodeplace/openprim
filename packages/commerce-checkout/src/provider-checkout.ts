import { and, eq, gt, inArray, isNotNull, like, lt, sql } from 'drizzle-orm'
import {
  type ChargeRequest, confirmRefund, confirmRefundFailed, confirmSettlement, ingestWebhook, type PaymentProvider, type RefundRequest,
} from '@openprim/billing'
import type { FulfillmentPorts, FulfillmentResult } from '@openprim/commerce-fulfillment'
import {
  failOrder, getOrderById, isOrderIdempotencyConflictError, lineRefundStates, markPaid, order, type Order, OrderNotFoundError, type OrderStatus, OrderValidationError, refundIntent,
} from '@openprim/commerce-orders'
import { executeRefund, MADE_ELSEWHERE, recordRefund, recordRefundFailed, type RefundLine } from '@openprim/commerce-orders/returns'
import type { PostgresTransaction, Querier, TransactionalDatabase } from '@openprim/db'
import { dbLedger, ledgerEntries } from '@openprim/ledger'
import { type Actor, can, system } from '@openprim/util/actor'
import { buildChargeKey, parseOrderId } from './charge-key.js'
import { CheckoutRequestConflictError, CheckoutSetupError } from './errors.js'
import { keepPayment } from './one-per-cart.js'
import { checkoutPayment, type PaymentsDbSchema } from './payments-schema.js'
import { releaseCode } from './promo-code.js'
import { quoteCheckout } from './quote.js'
import { RefundOpenError } from './refund-open.js'
import { checkoutCart } from './schema.js'
import { startCheckoutWith } from './start.js'
import type { CheckoutDeps, CheckoutInput, CheckoutQuote, OpenPayment, OpenPayments } from './types.js'

/** What every checkout with a payment provider takes. */
export type ProviderCheckoutSetup<S extends PaymentsDbSchema, Payments> = {
  db: TransactionalDatabase<S>
  payments: Payments
  /**
   * Delivers the lines of the order it gets. It is called again after a failure and may run twice at once, so it must not deliver
   * a line twice. `(order) => fulfillOrder(ports, order, { automatic: true })` does all of that.
   */
  deliver: (order: Order) => Promise<FulfillmentResult | void>
  /**
   * What shipping costs, for example `490n`. With tax, when the prices of the cart have it. Null means that the buyer has to choose
   * first. It runs in the transaction that makes the order, so read your own tables here and don't wait for a carrier. Without it,
   * shipping costs nothing.
   */
  shipping?: CheckoutDeps<S>['shipping']
  /** Runs once per order, in the transaction that marks it paid. Sell here what you had reserved. */
  onSettle?: (tx: PostgresTransaction<S>, order: Order) => Promise<void>
  /** Runs once per order, in the transaction that marks it failed. Give back here what you held for it, such as stock. */
  onFail?: (tx: PostgresTransaction<S>, order: Order) => Promise<void>
  /**
   * A cart has one open payment, also in two tabs: before it gets a second order, the payment of the first one is ended, or the first
   * order counts. It needs the ID of the buyer's cart in `cart.id`. Set it to false if yours has none.
   */
  onePerCart?: boolean
  /**
   * Gets everything a person should know, once each. The same text stays in `checkout_payment.note`. Default: `console.error`, which
   * also gets the message when your function fails.
   */
  report?: (message: string, error?: unknown) => void | Promise<void>
}

/** What the checkout asks of a provider. */
export type Gateway = {
  /** Saved in `checkout_payment.provider`. */
  provider: 'paypal' | 'stripe'
  /** For messages to a person. */
  name: string
  /** Where a person looks at money that the provider took back. */
  disputes: string
  payments: Pick<PaymentProvider, 'refund' | 'reconcileRefund' | 'checkAmount'>
  /** Starts a payment. The same key gives the same payment. */
  charge(request: ChargeRequest, orderId: string): Promise<{ paymentId: string; clientSecret: string }>
  /**
   * How the payment is. While the order waits for its money, this may take it. For any other order (`wanted` is false) nobody may pay
   * it any more. Null when nothing was taken.
   */
  read(payment: OpenPayment, wanted: boolean): Promise<Reading>
  /** Ends a payment that waits for the buyer. */
  giveUp(payment: OpenPayment): Promise<Reading>
  /** Null when the provider still works on it. */
  refund(request: RefundRequest): Promise<ListedRefund | null>
  /** What a refund has as its `reference`, when it was sent under this key. */
  reference(refundKey: string): string | Promise<string>
  parse(raw: string, headers: Headers): Promise<{ eventId: string; about: About | null }>
  /** The buyer pays on your page, so a repeated `start` has to look whether they did. */
  paysHere: boolean
}

/** `status` is COMPLETED, FAILED or CANCELLED. Any other one means that the provider still works on it. */
export type ListedRefund = { id: string; status: string; amount: bigint; currency: string; reference?: string }

type Money = { providerRef: string; amount: bigint; currency: string; refundedAmount?: bigint; refunds?: ListedRefund[] }
export type Reading =
  | ({ kind: 'settled' | 'refunded' } & Money)
  | { kind: 'requires_client_action'; clientSecret: string }
  | { kind: 'pending' }
  | { kind: 'failed'; reason?: 'abandoned' }
  | null

/** What a webhook event is about. */
export type About = {
  paymentId?: string
  captureId?: string
  /** The refund it tells of, because the provider's list may not have it yet. */
  made?: ListedRefund
  /** The provider took the money back. */
  reversed?: boolean
  /** The payment failed after the buyer was done. */
  over?: boolean
  /** It says that money came, so a look that finds none is too early. */
  needsMoney?: boolean
}

/** Show the buyer this status. With a `clientSecret` they still have to pay: PayPal's page, or the secret for Stripe's form. */
export type CheckoutPaymentState = { status: OrderStatus; clientSecret?: string }

type Db = TransactionalDatabase<PaymentsDbSchema>

/** Only a refund that was asked for through `refund` has this mark, and only one with the mark is ever sent. */
const ASKED = 'checkout-refund:'
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
/** As long as `executeRefund` sends a refund again. */
const RESEND = 23 * 60 * MINUTE
/** Somebody else said what became of the delivery. */
const DELIVERED: ReadonlySet<OrderStatus> = new Set(['fulfilled', 'completed', 'unfulfillable'])
const ORDER_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/** The order's ID as PostgreSQL writes it, if this user may change the order. For anyone else it doesn't exist. */
function orderFor(user: Actor, orderId: string): string {
  if (!Array.isArray(user.capabilities) || !can(user, 'orders.manage') || !ORDER_ID.test(orderId)) throw new OrderNotFoundError(orderId)
  if (typeof user.userId !== 'string' || !user.userId.trim()) throw new OrderValidationError('userId')
  return orderId.toLowerCase()
}

/** The checkouts of each database. PayPal and Stripe share the carts of a shop, so one has to find a payment of the other. */
const shops = new WeakMap<object, Map<string, Shop>>()
type Shop = {
  gateway: Gateway
  finish: (orderId: string) => Promise<CheckoutPaymentState | null>
  onFail: CheckoutDeps<PaymentsDbSchema>['onFail'] | undefined
}

/**
 * Takes payments for the orders of this package. Every call reads what the provider has and brings the order, the ledger and the
 * delivery in line with it, so calls may be repeated, run at the same time or stop halfway.
 */
export function providerCheckout<S extends PaymentsDbSchema, Payments>(setup: ProviderCheckoutSetup<S, Payments>, gateway: Gateway) {
  const { deliver, report = console.error } = setup
  const db = setup.db as unknown as Db
  const { name } = gateway
  const { shipping, onSettle, onFail } = setup as unknown as Pick<CheckoutDeps<PaymentsDbSchema>, 'shipping' | 'onSettle' | 'onFail'>
  /** The order, when it is paid with this provider. */
  const paidHere = (orderId: string) => and(eq(checkoutPayment.orderId, orderId), eq(checkoutPayment.provider, gateway.provider))
  const unchecked = (orderId: string, error: unknown) => `Order ${orderId} could not be checked at ${name}: ${messageOf(error)}. It is tried again`

  const provider: PaymentProvider = {
    ...gateway.payments,
    provider: gateway.provider,
    emitsInvoiceOnCharge: false,
    async charge(request) {
      const orderId = parseOrderId(request.chargeKey)
      const { paymentId, clientSecret } = await gateway.charge(request, orderId)
      // Both or neither, before the buyer gets it: a cart that doesn't know its payment can't end it.
      await db.transaction(async (tx) => {
        if (setup.onePerCart !== false) await tx.update(checkoutCart).set({ providerRef: paymentId }).where(eq(checkoutCart.orderId, orderId))
        await tx.update(checkoutPayment).set({ paymentId }).where(eq(checkoutPayment.orderId, orderId))
      })
      return { kind: 'requires_client_action', chargeKey: request.chargeKey, providerRef: paymentId, clientSecret }
    },
    async parseWebhook(raw, headers) {
      const { eventId, about } = await gateway.parse(raw, headers)
      // It only starts a new look at the provider, and that one books what there is.
      return { eventId, kind: 'other', raw: about }
    },
  }
  /** The checkout that takes the payment of this order. */
  async function shopOf(orderId: string, q: Querier<PaymentsDbSchema> = db): Promise<Shop> {
    const [row] = await q.select({ provider: checkoutPayment.provider }).from(checkoutPayment).where(eq(checkoutPayment.orderId, orderId))
    if (!row || row.provider === gateway.provider) return { gateway, finish, onFail }
    const other = shops.get(setup.db)?.get(row.provider)
    if (!other) throw new CheckoutSetupError(`order ${orderId} is paid with ${row.provider}, so make that checkout on this server too, with the same db`)
    return other
  }
  const openPayments: OpenPayments = {
    // The first order still waits for its money. When the buyer has approved it at PayPal, this takes it, and that order counts.
    readCharge: async (payment) => ({ kind: kindOf(await (await shopOf(parseOrderId(payment.chargeKey))).gateway.read(payment, true)) }),
    cancelCharge: async (payment) => ({ kind: kindOf(await (await shopOf(parseOrderId(payment.chargeKey))).gateway.giveUp(payment)) }),
  }
  const startDeps: CheckoutDeps<PaymentsDbSchema> = {
    db, provider, shipping,
    // The provider makes one payment per key, so nothing has to stop a second request.
    intentStore: { claimIntent: async () => 'won' as const, recordProviderRef: async () => {}, markIntentSettled: async () => {}, listUnsettledIntents: async () => [] },
    // Only an order that costs nothing is paid there. `finish` delivers it, as every other one.
    onSettle,
    fulfillment: {} as FulfillmentPorts,
    // A new order can end one of the other checkout. What was held for that one is given back there.
    onFail: async (tx, failed) => { await (await shopOf(failed.id, tx as unknown as Querier<PaymentsDbSchema>)).onFail?.(tx, failed) },
    ...(setup.onePerCart === false ? {} : { onePerCart: openPayments }),
  }

  /** What the buyer would pay, for the page of the cart, as `start` works it out. It makes no order, and a promo code stays unused. */
  const quote = (input: Omit<CheckoutInput, 'idempotencyKey' | 'total'>): Promise<CheckoutQuote> => quoteCheckout(startDeps, input)

  /** Makes the order and gives the buyer what they need to pay. Repeat it with the same `idempotencyKey`. */
  async function start(input: CheckoutInput): Promise<{ orderId: string } & CheckoutPaymentState> {
    let repeated = false
    const started = await startCheckoutWith(startDeps, input, async (tx, orderId, isNew) => {
      repeated = !isNew
      if (isNew) await tx.insert(checkoutPayment).values({ orderId, provider: gateway.provider })
      // Another provider already has the order, and the buyer may have paid there.
      else if ((await tx.select().from(checkoutPayment).where(paidHere(orderId))).length === 0) throw new CheckoutRequestConflictError()
    })
    const { orderId, clientSecret } = started
    if (clientSecret && !(repeated && gateway.paysHere)) return { orderId, status: 'charging', clientSecret }
    // The buyer was here before. When the provider's answer got lost that time, ask again.
    const [open] = await db.select({ provider: checkoutPayment.provider, paymentId: checkoutPayment.paymentId, status: order.status, total: order.total, currency: order.currency })
      .from(checkoutPayment).innerJoin(order, eq(order.id, checkoutPayment.orderId)).where(eq(order.id, orderId))
    // The first order of the cart counts, and the buyer has paid it with the other provider.
    if (open && open.provider !== gateway.provider) return { orderId, status: (await (await shopOf(orderId)).finish(orderId))?.status ?? open.status }
    if (open?.status === 'charging' && !open.paymentId) {
      const charged = await provider.charge({ chargeKey: buildChargeKey(orderId), amount: open.total, currency: open.currency })
      if (startDeps.onePerCart && charged.providerRef) await keepPayment(startDeps, startDeps.onePerCart, orderId, charged.providerRef)
    }
    return { orderId, ...(await finish(orderId) ?? { status: 'charging' }) }
  }

  /** Call it on the return page. It marks the order paid when the money is there, and delivers it. Null when the order isn't one of these. */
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

  /** Your webhook route. The provider sends an event again after any answer that isn't 2xx. */
  const webhook = (request: Request): Promise<Response> => ingestWebhook(request, {
    provider, ledger: dbLedger(db),
    // Every event only starts a new look at the provider, so a repeated one does no harm.
    dedupStore: { claim: async () => 'won', markProcessed: async () => {} },
    dispatch: async (event) => {
      const about = event.kind === 'other' ? event.raw as About | null : null
      const { paymentId, captureId } = about ?? {}
      if (!about || (!paymentId && !captureId)) return
      const [known] = await db.select({ orderId: checkoutPayment.orderId }).from(checkoutPayment)
        .where(and(eq(checkoutPayment.provider, gateway.provider), paymentId ? eq(checkoutPayment.paymentId, paymentId) : eq(checkoutPayment.captureId, captureId!)))
      if (!known) return
      const { orderId } = known
      if (about.reversed) await db.update(checkoutPayment).set({ reversed: true }).where(eq(checkoutPayment.orderId, orderId))
      let now: Awaited<ReturnType<typeof sync>>
      try {
        now = await sync(orderId, about)
        if (!now?.money && about.needsMoney) throw new Error('its order does not show the money yet')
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
        WHERE provider = ${gateway.provider} AND checked_at < now() - CASE WHEN created_at < now() - interval '4 hours' THEN interval '1 hour' ELSE interval '4 minutes' END AND order_id IN (
          SELECT order_id FROM checkout_payment WHERE NOT done UNION SELECT order_id FROM refund_intent WHERE status = 'pending')
        ORDER BY checked_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING order_id`)
    const [row] = (Array.isArray(found) ? found : (found as { rows: unknown[] }).rows) as Array<{ order_id: string }>
    return row?.order_id
  }

  /** Sends the refunds that the provider doesn't have yet. A new one may still be on its way. */
  async function sendAgain(orderId: string, held: ReadonlySet<string>): Promise<void> {
    const asked = await db.select().from(refundIntent).where(and(
      eq(refundIntent.orderId, orderId), eq(refundIntent.status, 'pending'), like(refundIntent.operationId, `${ASKED}%`),
      lt(refundIntent.createdAt, new Date(Date.now() - 5 * MINUTE)), gt(refundIntent.createdAt, new Date(Date.now() - RESEND))))
    for (const { lines, operationId } of asked) {
      const again = Object.entries(lines ?? {}).map(([orderLineId, { qty, amount }]) => ({ orderLineId, qty, amount: BigInt(amount) }))
      await send(orderId, again, operationId!, held).catch((error: unknown) => {
        // The provider refused it for good. The next run sees that, and says so.
        if ((error as { code?: unknown } | null)?.code !== 'REFUND_FAILED') throw error
      })
    }
  }

  /**
   * Sends money back. `user` needs the permission `orders.manage`; for anyone else the order doesn't exist. Use one
   * `operationId` for each refund you want, so a repeated call pays once. `pending` means that the provider finishes it later.
   *
   * After a `RefundOpenError` the refund is saved and gets finished by itself, so nobody should refund it at the provider too.
   * Every other error means that no money was sent.
   */
  async function refund(user: Actor, given: string, lines: RefundLine[], operationId: string): Promise<{ kind: 'refunded' | 'pending' }> {
    const orderId = orderFor(user, given)
    if (typeof operationId !== 'string' || !operationId.trim()) throw new OrderValidationError('operationId')
    const operation = ASKED + operationId
    try {
      // First see what went back at the provider already, so nobody gets more than they paid.
      const found = await lookAndTell(orderId)
      if (!found) throw new OrderNotFoundError(orderId)
      // Before the refund is saved, because one that the provider can never make would stay open.
      const [asked] = await db.select({ currency: order.currency }).from(order).where(eq(order.id, orderId))
      const sum = lines.reduce((all, { amount }) => all + amount, 0n)
      if (asked && sum > 0n) gateway.payments.checkAmount?.(sum, asked.currency)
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
  async function markDelivered(user: Actor, given: string): Promise<void> {
    const orderId = orderFor(user, given)
    const paid = await db.update(checkoutPayment).set({ delivered: true, done: false })
      .where(and(paidHere(orderId), isNotNull(checkoutPayment.captureId))).returning({ orderId: checkoutPayment.orderId })
    if (paid.length === 0) throw new OrderNotFoundError(orderId)
    await finish(orderId)
  }

  async function send(orderId: string, lines: RefundLine[], operationId: string, held: ReadonlySet<string>): Promise<{ kind: 'refunded' | 'pending' }> {
    if (!operationId.startsWith(ASKED)) throw new Error(`Refund "${operationId}" of order ${orderId} was not asked for`)
    let made: ListedRefund | undefined
    const before = await executeRefund(db, system, orderId, lines, async (request) => {
      if (held.has(request.refundId)) return { kind: 'pending' }
      made = await gateway.refund({ ...request, providerChargeId: request.chargeKey }) ?? undefined
      // `save` marks it as made, in the transaction that books it.
      return { kind: 'pending' }
    }, { operationId })
    if (before.kind === 'refunded') return { kind: 'refunded' }
    await lookAndTell(orderId, made ? { made } : {})
    return { kind: made ? 'refunded' : 'pending' }
  }

  /** Brings the order in line with the provider and delivers what is owed. */
  async function sync(orderId: string, about: About = {}): Promise<{ state: CheckoutPaymentState; money: boolean; held: ReadonlySet<string>; undelivered?: unknown } | null> {
    const found = await lookAndTell(orderId, about)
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

  async function lookAndTell(orderId: string, about: About = {}) {
    const found = await look(orderId, about)
    // With something left to deliver, the delivery decides what there is to say.
    if (found?.owed.lines.length === 0) await tell(orderId, found.note)
    return found
  }

  /** Reads the provider and saves what it says. It delivers nothing. */
  async function look(orderId: string, { made, over = false }: About) {
    const [row] = await db.select({ paymentId: checkoutPayment.paymentId, status: order.status, total: order.total, currency: order.currency, startedAt: checkoutPayment.createdAt })
      .from(checkoutPayment).innerJoin(order, eq(order.id, checkoutPayment.orderId)).where(paidHere(orderId))
    if (!row) return null
    let reading: Reading = null
    if (row.paymentId) {
      const request = { chargeKey: buildChargeKey(orderId), providerRef: row.paymentId, amount: row.total, currency: row.currency }
      const waits = row.status === 'charging'
      reading = await gateway.read(request, waits)
      // End the payment before the order, so that nobody can pay for an order that has failed.
      if (waits && reading?.kind === 'requires_client_action' && (over || Date.now() - row.startedAt.getTime() > DAY)) {
        reading = await gateway.giveUp(request)
        if (reading?.kind === 'failed' && !over) reading = { kind: 'failed', reason: 'abandoned' }
      }
    }
    return { ...await save(orderId, reading, made), reading }
  }

  /** One transaction: the order, its refunds and the ledger change together or not at all. */
  const save = (orderId: string, reading: Reading, made?: ListedRefund, delivered: readonly string[] = []) => db.transaction(async (tx) => {
    const [before] = await tx.select().from(order).where(eq(order.id, orderId)).for('update')
    const [own] = await tx.select().from(checkoutPayment).where(eq(checkoutPayment.orderId, orderId)).for('update')
    if (!before || !own) throw new OrderNotFoundError(orderId)
    const chargeKey = buildChargeKey(orderId)
    const notes: string[] = []
    const money = reading?.kind === 'settled' || reading?.kind === 'refunded' ? reading : null
    const lost = before.status === 'failed' || before.status === 'cancelled'
    let refundsOpen = false
    let openElsewhere = false
    /** Our refunds that the provider has and still works on. */
    const held = new Set<string>()
    let back = 0n

    if (money) {
      await confirmSettlement(chargeKey, money, { ledger: dbLedger(tx) })
      if (before.status === 'charging') {
        if (await markPaid(tx, orderId, money.providerRef)) await tellHost(tx, orderId, onSettle)
      }
    } else if (before.status === 'charging') {
      // An order with a payment fails only after that payment has ended, so that nobody can pay it later.
      const abandoned = reading === null && !own.paymentId && Date.now() - own.createdAt.getTime() > DAY
      if (reading?.kind === 'failed' || abandoned) {
        const reason = reading?.kind === 'failed' ? reading.reason ?? 'refused' : 'abandoned'
        if (await failOrder(tx, orderId, `${gateway.provider}: ${reason}`)) {
          await releaseCode(tx, orderId)
          await tellHost(tx, orderId, onFail)
        }
      }
    }

    // A refund that the provider just told us about counts, also when its list doesn't have it, or is gone.
    const listed = money?.refunds ?? []
    const refunds = made && !listed.some(({ id }) => id === made.id) ? [...listed, made] : listed
    if (refunds.length > 0) {
      const pending = await tx.select({ id: refundIntent.id, refundKey: refundIntent.refundKey }).from(refundIntent)
        .where(and(eq(refundIntent.orderId, orderId), eq(refundIntent.status, 'pending')))
      const asked = new Map(await Promise.all(pending.map(async ({ id, refundKey }) => [await gateway.reference(refundKey), id] as const)))
      for (const refund of refunds) {
        const intentId = refund.reference ? asked.get(refund.reference) : undefined
        if (refund.status === 'FAILED' || refund.status === 'CANCELLED') {
          if (intentId) await tx.update(refundIntent).set({ status: 'failed', updatedAt: new Date() }).where(eq(refundIntent.id, intentId))
          else if (await cameBack(tx, orderId, refund, lost)) {
            notes.push(`The bank of the buyer sent ${inWords(refund.amount, refund.currency)} of refund ${refund.id} for order ${orderId} back to you. The buyer still waits for it, so pay them in another way`)
          }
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
        if (lost) await confirmRefund(`refund:${chargeKey}:${refund.id}`, { chargeKey, amount: refund.amount, currency: refund.currency }, { ledger: dbLedger(tx) })
        else await recordRefund(tx, { orderId, providerRef: refund.id, amount: refund.amount, ...(intentId ? { intentId } : {}) })
      }
    }
    if (money && lost && back < money.amount) {
      notes.push(`Order ${orderId} failed, but ${name} has ${inWords(money.amount - back, money.currency)} for it. Refund it at ${name}, and it gets booked by itself`)
    }

    const refunded = await tx.select().from(refundIntent).where(eq(refundIntent.orderId, orderId))
    let known = lost ? back : 0n
    for (const { status, refundKey, resultKey, amount } of refunded) {
      if (status !== 'executed') continue
      known += amount
      await confirmRefund(resultKey ?? refundKey, { chargeKey, amount, currency: before.currency }, { ledger: dbLedger(tx) })
    }
    if (money?.kind === 'refunded' && !refundsOpen && known < money.amount) {
      throw new Error(`all of its money went back, but ${name} lists only ${inWords(known, money.currency)}`)
    }
    if (own.reversed) notes.push(`${name} took back the payment of order ${orderId}. Look at it in ${gateway.disputes}`)
    for (const { status, seq, lines, operationId, providerRef } of refunded) {
      const again = refunded.some((later) => later.seq > seq && (later.lines === null || Object.keys(later.lines).some((line) => lines?.[line])))
      if (status === 'failed' && !providerRef && operationId?.startsWith(ASKED) && !again) {
        notes.push(`Refund "${operationId.slice(ASKED.length)}" of order ${orderId} did not go through, and no money was sent. Ask for it again with a new ID`)
      }
    }
    const elsewhere = refunded.filter(({ operationId }) => operationId?.startsWith(MADE_ELSEWHERE)).reduce((sum, { amount }) => sum + amount, 0n)
    if (elsewhere > 0n) notes.push(`${inWords(elsewhere, before.currency)} of order ${orderId} went back at ${name} and not through the shop. It is booked for the whole order, not for a line`)
    const waiting = refunded.filter(({ status }) => status === 'pending')
    for (const { id, createdAt } of waiting) {
      if (!held.has(id) && Date.now() - createdAt.getTime() > RESEND) {
        notes.push(`Refund ${id} of order ${orderId} is open for a day, and it is not sent any more. Look at the payment at ${name} and end the refund with resolvePendingRefund`)
      }
    }

    const now = await getOrderById(tx, system, orderId)
    if (!now) throw new OrderNotFoundError(orderId)
    const states = await lineRefundStates(tx, orderId)
    const paid = now.status === 'paid' || now.status === 'partially_refunded'
    // The bank sent their refund back. The buyer waits for money, so nobody delivers these by themselves.
    const sentBack = (lineId: string) => refunded.some(({ status, providerRef, lines }) => status === 'failed' && providerRef && (lines === null || lines[lineId]))
    const undelivered = paid && !own.delivered ? now.lines.filter((line) => !delivered.includes(line.id)) : []
    // Nobody knows yet which lines a refund is for that the provider still works on.
    const owed = openElsewhere || own.reversed ? [] : undelivered.filter((line) => states.get(line.id) === 'none' && !sentBack(line.id))
    // Refunded in part, or by a refund that names no line, or taken back: a person has to say what the buyer still gets.
    const unclear = undelivered.filter((line) => own.reversed || states.get(line.id) === 'partial' || (states.get(line.id) === 'none' && sentBack(line.id)))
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

  async function tellHost(tx: PostgresTransaction<PaymentsDbSchema>, orderId: string, tell: typeof onFail): Promise<void> {
    const now = tell && await getOrderById(tx, system, orderId)
    if (now) await tell?.(tx, now)
  }

  /** Books money back whose refund was made and then failed at the bank. False for a refund that never counted. */
  async function cameBack(tx: PostgresTransaction<PaymentsDbSchema>, orderId: string, { id, amount, currency }: ListedRefund, lost: boolean): Promise<boolean> {
    const chargeKey = buildChargeKey(orderId)
    const [made] = lost
      ? await tx.select({ key: ledgerEntries.idempotencyKey }).from(ledgerEntries).where(eq(ledgerEntries.idempotencyKey, `refund:${chargeKey}:${id}`))
      : await tx.select({ key: sql<string>`coalesce(${refundIntent.resultKey}, ${refundIntent.refundKey})` }).from(refundIntent)
          .where(and(eq(refundIntent.orderId, orderId), eq(refundIntent.providerRef, id), inArray(refundIntent.status, ['executed', 'failed'])))
    if (!made) return false
    await confirmRefundFailed(made.key, { chargeKey, amount, currency }, { ledger: dbLedger(tx) })
    if (!lost) await recordRefundFailed(tx, { orderId, providerRef: id, amount })
    return true
  }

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

  shops.set(setup.db, (shops.get(setup.db) ?? new Map<string, Shop>()).set(gateway.provider, { gateway, finish, onFail }))
  return { quote, start, finish, webhook, finishOpen, refund, markDelivered }
}

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)
/** For `onePerCart`: nothing taken means that the buyer could still pay, and a payment that failed is over. */
function kindOf(reading: Reading): string {
  if (reading === null) return 'requires_client_action'
  return reading.kind === 'failed' ? 'cancelled' : reading.kind
}

/** 190n and USD are `1.90 USD`. */
function inWords(amount: bigint, currency: string): string {
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2
  if (digits === 0) return `${amount} ${currency}`
  const text = amount.toString().padStart(digits + 1, '0')
  return `${text.slice(0, -digits)}.${text.slice(-digits)} ${currency}`
}
