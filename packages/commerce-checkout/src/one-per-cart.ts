import { and, eq, isNull, sql } from 'drizzle-orm'
import type { CartLine } from '@openprim/commerce-cart'
import { order, orderLine, type OrdersSchema } from '@openprim/commerce-orders'
import type { Querier, TransactionalDatabase } from '@openprim/db'
import { buildChargeKey } from './charge-key.js'
import { CheckoutSetupError, CheckoutValidationError, isCheckoutValidationError, isPaymentUnclearError, OrderNotChargeableError, PaymentUnclearError } from './errors.js'
import { failInTransaction } from './fail.js'
import { checkoutCart, checkoutRequest, type CheckoutDbSchema } from './schema.js'
import type { CheckoutDeps, CheckoutInput, OpenPayments } from './types.js'

type Deps<S extends OrdersSchema> = Pick<CheckoutDeps<S>, 'db' | 'onFail'>
type Line = Pick<CartLine, 'variantId' | 'qty'>
type Whose = { buyerUserId: string; cartId: unknown; idempotencyKey: string; requestHash: string; lines: readonly Line[] }

/** So long another call may still wait for the provider's answer. The database counts it, because the clock of a server can be wrong. */
const starting = sql<boolean>`${checkoutCart.createdAt} > now() - interval '60 seconds'`
/** So long after a payment, a cart with the same goods is the one that was paid: another tab loaded it before. */
const JUST_PAID_MS = 60_000
/** The buyer has paid or is done, so this order counts and no other one starts. */
const COUNTS: ReadonlySet<string> = new Set(['settled', 'refunded', 'pending'])

/** `charging` is here too: another call ended the first order and has the cart now, and the next look finds that one. */
const ENDED: ReadonlySet<string> = new Set(['charging', 'failed', 'cancelled'])

/** Another call has started an order for the cart since. */
class CartTaken extends Error {}

const isPaid = (status: string | null | undefined): boolean => typeof status === 'string' && status !== 'pending' && !ENDED.has(status)

/** Lets a cart have one open payment. Everything here is asked and changed before a new order gets a payment. */
export function onePerCart<S extends OrdersSchema>(deps: Deps<S>, payments: OpenPayments, { buyerUserId, cartId, idempotencyKey, requestHash, lines }: Whose) {
  if (typeof cartId !== 'string' || !/^[^\x00-\x1f\x7f]{1,200}$/.test(cartId)) throw new CheckoutValidationError('INVALID_INPUT')
  const db = deps.db as unknown as TransactionalDatabase<CheckoutDbSchema>
  const ours = and(eq(checkoutCart.buyerUserId, buyerUserId), eq(checkoutCart.cartId, cartId))

  /**
   * Whether the paid order is for this request, and not an earlier purchase with the same cart. A line that looks newer than the payment
   * proves nothing: the time in its ID can come from a server whose clock is ahead.
   */
  async function justPaid(orderId: string, paidAt: Date | null, starting: boolean): Promise<boolean> {
    // The clocks of two servers can differ here, too. `starting` is counted by the database, and is enough for a payment that comes at once.
    if (!starting && (!paidAt || Date.now() - paidAt.getTime() > JUST_PAID_MS)) return false
    const bought = await db.select({ variantId: orderLine.variantId, qty: orderLine.qty }).from(orderLine).where(eq(orderLine.orderId, orderId))
    return bought.length === lines.length && lines.every(({ variantId, qty }) => bought.some((line) => line.variantId === variantId && line.qty === qty))
  }

  /**
   * Makes room for a new order, or gives the first one when that is the one that counts. `raced` says that another call got the cart
   * while this one tried.
   */
  async function clear(raced: boolean): Promise<string | null> {
    const [again] = await db.select({ orderId: checkoutRequest.orderId, requestHash: checkoutRequest.requestHash }).from(checkoutRequest)
      .where(eq(checkoutRequest.idempotencyKey, idempotencyKey))
    // The same request again gets its own order, whatever became of it.
    if (again?.orderId) return null
    // It asked before, when the first order was still open.
    const waited = again?.requestHash === requestHash
    const [first] = await db.select({
      orderId: checkoutCart.orderId, providerRef: checkoutCart.providerRef, starting,
      status: order.status, paidAt: order.paidAt, total: order.total, currency: order.currency,
    }).from(checkoutCart).leftJoin(order, eq(order.id, checkoutCart.orderId)).where(ours)
    if (!first) return null
    const { orderId, providerRef } = first
    if (first.status !== 'charging') {
      // Two tabs at once, and the other one has paid already, or had nothing to pay.
      if (isPaid(first.status) && (raced || waited || await justPaid(orderId, first.paidAt, first.starting))) return orderId
      await db.delete(checkoutCart).where(and(ours, eq(checkoutCart.orderId, orderId)))
      return null
    }
    if (providerRef === null) {
      if (first.starting) throw new PaymentUnclearError(orderId)
      // That call was cut off, so no buyer has this payment.
      await end(orderId, null)
      return null
    }
    const ref = { chargeKey: buildChargeKey(orderId), providerRef, amount: first.total ?? 0n, currency: first.currency ?? '' }
    let kind: string
    try {
      ({ kind } = await payments.readCharge(ref))
      if (kind === 'requires_client_action') ({ kind } = await payments.cancelCharge(ref))
    } catch (error) {
      if (error instanceof CheckoutSetupError) throw error
      throw new PaymentUnclearError(orderId, error)
    }
    if (COUNTS.has(kind)) return orderId
    if (kind !== 'cancelled') throw new PaymentUnclearError(orderId)
    if (await end(orderId, providerRef)) return null
    // Something else changed the order meanwhile. When it got paid, it counts.
    const [now] = await db.select({ status: order.status }).from(order).where(eq(order.id, orderId))
    return now && !ENDED.has(now.status) ? orderId : null
  }

  /** Ends the first order and frees the cart, both or neither. */
  const end = (orderId: string, providerRef: string | null): Promise<boolean> => deps.db.transaction(async (tx) => {
    const carts = tx as unknown as Querier<CheckoutDbSchema>
    const [now] = await carts.select().from(checkoutCart).where(ours).for('update')
    // Another call was faster, or the payment has its ID by now. The next look tells.
    if (now?.orderId !== orderId || now.providerRef !== providerRef) return false
    if (!(await failInTransaction(deps, tx, orderId, 'the cart was checked out again'))) return false
    await carts.delete(checkoutCart).where(ours)
    return true
  })

  return {
    /** Runs `start`, which makes the order, once the cart is free. */
    async begin<T>(start: () => Promise<T>): Promise<T | { first: string }> {
      // When this request comes again, it gets the first order, if that one was paid meanwhile.
      const remember = () => db.insert(checkoutRequest).values({ idempotencyKey, buyerUserId, requestHash }).onConflictDoUpdate({
        // The buyer can have changed it since it waited the first time. A request with an order of its own stays as it is.
        target: checkoutRequest.idempotencyKey, set: { requestHash },
        setWhere: and(isNull(checkoutRequest.orderId), eq(checkoutRequest.buyerUserId, buyerUserId)),
      })
      try {
        for (let tries = 0; tries < 5; tries += 1) {
          const first = await clear(tries > 0)
          if (first) {
            await remember()
            return { first }
          }
          try {
            return await start()
          } catch (error) {
            if (!(error instanceof CartTaken)) throw error
          }
        }
        throw new PaymentUnclearError(null)
      } catch (error) {
        if (isPaymentUnclearError(error)) await remember()
        throw error
      }
    },
    /** Call it in the transaction that makes the order. */
    async claim(tx: Querier<OrdersSchema>, orderId: string): Promise<void> {
      const won = await (tx as unknown as Querier<CheckoutDbSchema>).insert(checkoutCart).values({ buyerUserId, cartId, orderId })
        .onConflictDoNothing({ target: [checkoutCart.buyerUserId, checkoutCart.cartId] }).returning({ orderId: checkoutCart.orderId })
      if (won.length === 0) throw new CartTaken()
    },
    /**
     * For a promo code that doesn't work: when another call has the cart by now, it can have the code, too. Then throw this, and the
     * next look at the cart decides.
     */
    async taken(tx: Querier<OrdersSchema>): Promise<Error | undefined> {
      const [row] = await (tx as unknown as Querier<CheckoutDbSchema>).select({ orderId: checkoutCart.orderId }).from(checkoutCart).where(ours)
      return row && new CartTaken()
    },
    /** The key of the request whose order a new one would end. */
    async open(tx: Querier<OrdersSchema>): Promise<string | undefined> {
      const [row] = await (tx as unknown as Querier<CheckoutDbSchema>).select({ key: checkoutRequest.idempotencyKey }).from(checkoutCart)
        .innerJoin(order, eq(order.id, checkoutCart.orderId)).innerJoin(checkoutRequest, eq(checkoutRequest.orderId, checkoutCart.orderId))
        .where(and(ours, eq(order.status, 'charging')))
      return row?.key
    },
    keep: (orderId: string, providerRef: string) => keepPayment(deps, payments, orderId, providerRef),
  }
}

/**
 * What was paid has left the cart, so a request that comes again has an empty one. It gets the order that it waited for, or its own, when
 * that one is paid. Null when there is none, or when `error` is about something else.
 */
export async function orderOfEmptyCart<S extends OrdersSchema>(
  deps: Pick<CheckoutDeps<S>, 'db' | 'onePerCart'>, { cart, buyerRef, idempotencyKey }: CheckoutInput, error: unknown,
): Promise<string | null> {
  if (!deps.onePerCart || !isCheckoutValidationError(error) || error.reason !== 'EMPTY_CART') return null
  const db = deps.db as unknown as TransactionalDatabase<CheckoutDbSchema>
  const [asked] = await db.select({ orderId: checkoutRequest.orderId }).from(checkoutRequest)
    .where(and(eq(checkoutRequest.idempotencyKey, idempotencyKey), eq(checkoutRequest.buyerUserId, buyerRef.userId)))
  if (!asked) return null
  const [found] = asked.orderId !== null
    ? await db.select({ id: order.id, status: order.status }).from(order).where(eq(order.id, asked.orderId))
    : await db.select({ id: order.id, status: order.status }).from(checkoutCart).innerJoin(order, eq(order.id, checkoutCart.orderId))
        .where(and(eq(checkoutCart.buyerUserId, buyerRef.userId), eq(checkoutCart.cartId, String(cart.id))))
  return found && isPaid(found.status) ? found.id : null
}

/** Saves which payment the order has, before the buyer gets it. When the cart has started another order since, this payment ends. */
export async function keepPayment<S extends OrdersSchema>(deps: Deps<S>, payments: OpenPayments, orderId: string, providerRef: string): Promise<void> {
  const db = deps.db as unknown as TransactionalDatabase<CheckoutDbSchema>
  const kept = await db.update(checkoutCart).set({ providerRef }).where(eq(checkoutCart.orderId, orderId)).returning({ orderId: checkoutCart.orderId })
  if (kept.length > 0) return
  const [now] = await db.select({ status: order.status, total: order.total, currency: order.currency }).from(order).where(eq(order.id, orderId))
  // An order from before `onePerCart` was set has no cart, and one that is paid by now has left it.
  if (now && now.status !== 'failed' && now.status !== 'cancelled') return
  // The buyer never got it. If money comes all the same, it is late money of a failed order, and that gets reported.
  if (now) await payments.cancelCharge({ chargeKey: buildChargeKey(orderId), providerRef, amount: now.total, currency: now.currency }).catch(() => {})
  throw new OrderNotChargeableError(orderId)
}
