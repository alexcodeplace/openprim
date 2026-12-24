import { and, eq } from 'drizzle-orm'
import { order, type OrdersSchema } from '@openprim/commerce-orders'
import type { Querier, TransactionalDatabase } from '@openprim/db'
import { buildChargeKey } from './charge-key.js'
import { CheckoutSetupError, CheckoutValidationError, OrderNotChargeableError, PaymentUnclearError } from './errors.js'
import { failInTransaction } from './fail.js'
import { checkoutCart, checkoutRequest, type CheckoutDbSchema } from './schema.js'
import type { CheckoutDeps, OpenPayments } from './types.js'

type Deps<S extends OrdersSchema> = Pick<CheckoutDeps<S>, 'db' | 'onFail'>
type Whose = { buyerUserId: string; cartId: unknown; idempotencyKey: string }

/** So long another call may still wait for the provider's answer. */
const STARTING_MS = 60_000
/** The buyer has paid or is done, so this order counts and no other one starts. */
const COUNTS: ReadonlySet<string> = new Set(['settled', 'refunded', 'pending'])

/** `charging` is here too: another call ended the first order and has the cart now, and the next look finds that one. */
const ENDED: ReadonlySet<string> = new Set(['charging', 'failed', 'cancelled'])

/** Another call has started an order for the cart since. */
class CartTaken extends Error {}

/** Lets a cart have one open payment. Everything here is asked and changed before a new order gets a payment. */
export function onePerCart<S extends OrdersSchema>(deps: Deps<S>, payments: OpenPayments, { buyerUserId, cartId, idempotencyKey }: Whose) {
  if (typeof cartId !== 'string' || !/^[^\x00-\x1f\x7f]{1,200}$/.test(cartId)) throw new CheckoutValidationError('INVALID_INPUT')
  const db = deps.db as unknown as TransactionalDatabase<CheckoutDbSchema>
  const ours = and(eq(checkoutCart.buyerUserId, buyerUserId), eq(checkoutCart.cartId, cartId))

  /**
   * Makes room for a new order, or gives the first one when that is the one that counts. `raced` says that another call got the cart
   * while this one tried.
   */
  async function clear(raced: boolean): Promise<string | null> {
    // The same request again gets its own order, whatever became of it.
    const [again] = await db.select({ key: checkoutRequest.idempotencyKey }).from(checkoutRequest).where(eq(checkoutRequest.idempotencyKey, idempotencyKey))
    if (again) return null
    const [first] = await db.select({
      orderId: checkoutCart.orderId, providerRef: checkoutCart.providerRef, startedAt: checkoutCart.createdAt,
      status: order.status, total: order.total, currency: order.currency,
    }).from(checkoutCart).leftJoin(order, eq(order.id, checkoutCart.orderId)).where(ours)
    if (!first) return null
    const { orderId, providerRef } = first
    if (first.status !== 'charging') {
      // Two tabs at once, and the other one has paid already, or had nothing to pay.
      if (raced && first.status !== null && !ENDED.has(first.status)) return orderId
      await db.delete(checkoutCart).where(and(ours, eq(checkoutCart.orderId, orderId)))
      return null
    }
    if (providerRef === null) {
      if (Date.now() - first.startedAt.getTime() < STARTING_MS) throw new PaymentUnclearError(orderId)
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
      for (let tries = 0; tries < 5; tries += 1) {
        const first = await clear(tries > 0)
        if (first) return { first }
        try {
          return await start()
        } catch (error) {
          if (!(error instanceof CartTaken)) throw error
        }
      }
      throw new PaymentUnclearError(null)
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
