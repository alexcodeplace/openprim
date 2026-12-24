/**
 * A shop with one seller. The goods are held before the buyer pays: they are sold when the order is paid, and back on sale when it fails.
 * All tables are in one database, so an order, its payment and its delivery are saved together. In an app, `db` is
 * `neon(url, schema)` from `@openprim/db/neon`, for example, and Drizzle Kit makes the tables.
 */
import { and, asc, eq, isNull } from 'drizzle-orm'
import { customAuthSchema, pushSchema as pushAuth } from '@openprim/auth/engine-custom'
import { linksSchema, pushSchema as pushLinks } from '@openprim/auth/links'
import type { PaymentProvider } from '@openprim/billing'
import { billingSchema, dbIntents, pushSchema as pushBilling } from '@openprim/billing/store-db'
import { cartReduce, type Cart } from '@openprim/commerce-cart'
import { cartSchema, dbCart, pushSchema as pushCart } from '@openprim/commerce-cart/store-db'
import { catalogSchema, pushSchema as pushCatalog } from '@openprim/commerce-catalog'
import {
  checkoutDbSchema, checkoutRequest, pushSchema as pushCheckout, startCheckout, type CheckoutDeps, type CheckoutInput, type OpenPayments,
  type Order,
} from '@openprim/commerce-checkout'
import { fulfillmentDbSchema, pushSchema as pushFulfillment } from '@openprim/commerce-fulfillment'
import { consume, inventorySchema, pushSchema as pushInventory, release, reserve, stockReservation } from '@openprim/commerce-inventory'
import { order as orders, pushSchema as pushOrders } from '@openprim/commerce-orders'
import { promotionsSchema, pushSchema as pushPromotions } from '@openprim/commerce-promotions'
import { pushReviewsSchema, reviewsSchema } from '@openprim/commerce-reviews'
import type { PostgresTransaction } from '@openprim/db'
import { pglite } from '@openprim/db/pglite'
import { pushSchema as pushRateLimits, rateLimitSchema } from '@openprim/db/rate-limit'
import { jobsSchema, pushSchema as pushJobs } from '@openprim/jobs'
import { ledgerSchema, pushSchema as pushLedger } from '@openprim/ledger'
import { createFakeFulfillmentPorts } from './fulfillment.js'

const schema = {
  ...customAuthSchema, ...linksSchema, ...rateLimitSchema,
  ...catalogSchema, ...cartSchema, ...inventorySchema, ...promotionsSchema, ...reviewsSchema,
  ...checkoutDbSchema, ...fulfillmentDbSchema, ...billingSchema, ...ledgerSchema, ...jobsSchema,
}

type Tx = PostgresTransaction<typeof schema>

const UNPAID: ReadonlySet<Order['status']> = new Set(['pending', 'charging', 'failed', 'cancelled'])

/** What is held for an order. `hold` below uses the `idempotencyKey` of the checkout, because there is no order yet. */
const heldFor = (tx: Tx, order: Order) =>
  tx.select({ id: stockReservation.id }).from(stockReservation)
    .innerJoin(checkoutRequest, eq(checkoutRequest.idempotencyKey, stockReservation.holderRef))
    .where(and(eq(checkoutRequest.orderId, order.id), isNull(stockReservation.consumedAt), isNull(stockReservation.releasedAt)))
    .orderBy(asc(stockReservation.variantId))

/** The order of a request. Nothing when it has none. */
async function orderFor(tx: Tx, idempotencyKey: string) {
  const [made] = await tx.select({ id: orders.id, status: orders.status, buyerUserId: orders.buyerUserId }).from(checkoutRequest)
    .innerJoin(orders, eq(orders.id, checkoutRequest.orderId)).where(eq(checkoutRequest.idempotencyKey, idempotencyKey))
  return made
}

/** `stripe(…)` from `@openprim/billing/stripe` is such a provider. */
export async function createShop(provider: PaymentProvider & OpenPayments) {
  const db = pglite(schema)
  await pushAuth(db)
  await pushLinks(db)
  await pushRateLimits(db)
  await pushCatalog(db)
  await pushCart(db)
  await pushInventory(db)
  await pushPromotions(db)
  await pushOrders(db)
  await pushCheckout(db)
  await pushFulfillment(db)
  await pushReviewsSchema(db)
  await pushBilling(db)
  await pushLedger(db)
  await pushJobs(db)

  const checkout: CheckoutDeps<typeof schema> = {
    db,
    provider,
    // Somebody who presses "pay" in two tabs pays once.
    onePerCart: provider,
    intentStore: dbIntents(db),
    fulfillment: createFakeFulfillmentPorts(db),
    // 25.00, or nothing from 200.00 on. Null: the buyer has to choose first.
    shipping: (_tx, { delivery, subtotal, discount }) => {
      if (delivery.service !== 'post') return null
      return subtotal - discount >= 20_000n ? 0n : 2_500n
    },
    onSettle: async (tx, order) => {
      for (const { id } of await heldFor(tx, order)) await consume(tx, id)
      // What the buyer put into the cart while they paid stays there.
      const { buyerRef, lines } = order
      if ('userId' in buyerRef) {
        await dbCart(tx).update(buyerRef, (cart) => lines.reduce((left, { variantId }) => cartReduce(left, { type: 'removeLine', variantId }), cart))
      }
    },
    onFail: async (tx, order) => { for (const { id } of await heldFor(tx, order)) await release(tx, id) },
  }

  /** It throws `OversoldError` when something isn't there any more, and holds nothing then. */
  const hold = (cart: Cart, idempotencyKey: string) => db.transaction(async (tx) => {
    // The same request again has its goods, or has sold them already.
    if (await orderFor(tx, idempotencyKey)) return
    // Everybody in the same order, so that two buyers never wait for each other.
    for (const { variantId, qty } of [...cart.lines].sort((a, b) => (a.variantId < b.variantId ? -1 : 1))) {
      await reserve(tx, { variantId, qty, holderRef: idempotencyKey, now: new Date() })
    }
  })

  /** Only an order that waits for its money keeps what was held for it. */
  const giveBack = (idempotencyKey: string) => db.transaction(async (tx) => {
    const status = (await orderFor(tx, idempotencyKey))?.status
    if (status === 'pending' || status === 'charging') return
    const held = await tx.select({ id: stockReservation.id }).from(stockReservation)
      .where(and(eq(stockReservation.holderRef, idempotencyKey), isNull(stockReservation.consumedAt), isNull(stockReservation.releasedAt)))
      .orderBy(asc(stockReservation.variantId))
    for (const { id } of held) await release(tx, id)
  })

  /**
   * The buyer pays. `onFail` runs only for an order, and `startCheckout` can refuse before there is one, such as with `TOTAL_CHANGED`.
   * It can also answer with the first order of the cart, which has goods of its own. So look afterwards what is still needed.
   */
  const pay = async (input: CheckoutInput): Promise<{ orderId: string; clientSecret?: string }> => {
    // The answer got lost, and the browser asks again. What was paid has left the cart, so the cart can't say any more what it was.
    const made = await db.transaction((tx) => orderFor(tx, input.idempotencyKey))
    if (made?.buyerUserId === input.buyerRef.userId && !UNPAID.has(made.status)) return { orderId: made.id }
    await hold(input.cart, input.idempotencyKey)
    try {
      return await startCheckout(checkout, input)
    } finally {
      await giveBack(input.idempotencyKey)
    }
  }
  return { db, carts: dbCart(db), checkout, pay }
}

export type Shop = Awaited<ReturnType<typeof createShop>>
