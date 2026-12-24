/**
 * A shop with one seller. The goods are held before the buyer pays: they are sold when the order is paid, and back on sale when it fails.
 * All tables are in one database, so an order, its payment and its delivery are saved together. In an app, `db` is
 * `neon(url, schema)` from `@openprim/db/neon`, for example, and Drizzle Kit makes the tables.
 */
import { and, asc, eq, isNull } from 'drizzle-orm'
import type { PaymentProvider } from '@openprim/billing'
import { billingSchema, dbIntents, pushSchema as pushBilling } from '@openprim/billing/store-db'
import { cartReduce, type Cart } from '@openprim/commerce-cart'
import { cartSchema, dbCart, pushSchema as pushCart } from '@openprim/commerce-cart/store-db'
import { catalogSchema, pushSchema as pushCatalog } from '@openprim/commerce-catalog'
import { checkoutDbSchema, checkoutRequest, pushSchema as pushCheckout, type CheckoutDeps, type Order } from '@openprim/commerce-checkout'
import { fulfillmentDbSchema, pushSchema as pushFulfillment } from '@openprim/commerce-fulfillment'
import { consume, inventorySchema, pushSchema as pushInventory, release, reserve, stockReservation } from '@openprim/commerce-inventory'
import { pushSchema as pushOrders } from '@openprim/commerce-orders'
import { promotionsSchema, pushSchema as pushPromotions } from '@openprim/commerce-promotions'
import { pushReviewsSchema, reviewsSchema } from '@openprim/commerce-reviews'
import type { PostgresTransaction } from '@openprim/db'
import { createPgliteClient } from '@openprim/db/pglite'
import { jobsSchema, pushSchema as pushJobs } from '@openprim/jobs'
import { ledgerSchema, pushSchema as pushLedger } from '@openprim/ledger'
import { createFakeFulfillmentPorts } from './fulfillment.js'

const schema = {
  ...catalogSchema, ...cartSchema, ...inventorySchema, ...promotionsSchema, ...reviewsSchema,
  ...checkoutDbSchema, ...fulfillmentDbSchema, ...billingSchema, ...ledgerSchema, ...jobsSchema,
}

type Tx = PostgresTransaction<typeof schema>

/** What is held for an order. `hold` below uses the `idempotencyKey` of the checkout, because there is no order yet. */
const heldFor = (tx: Tx, order: Order) =>
  tx.select({ id: stockReservation.id }).from(stockReservation)
    .innerJoin(checkoutRequest, eq(checkoutRequest.idempotencyKey, stockReservation.holderRef))
    .where(and(eq(checkoutRequest.orderId, order.id), isNull(stockReservation.consumedAt), isNull(stockReservation.releasedAt)))
    .orderBy(asc(stockReservation.variantId))

export async function createShop(provider: PaymentProvider) {
  const db = createPgliteClient({ schema })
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

  /**
   * Before the buyer pays. It throws `OversoldError` when something isn't there any more, and holds nothing then. When `startCheckout`
   * refuses before there is an order, such as with `TOTAL_CHANGED`, no `onFail` runs: release what you held yourself.
   */
  const hold = (cart: Cart, idempotencyKey: string) => db.transaction(async (tx) => {
    // Everybody in the same order, so that two buyers never wait for each other.
    for (const { variantId, qty } of [...cart.lines].sort((a, b) => (a.variantId < b.variantId ? -1 : 1))) {
      await reserve(tx, { variantId, qty, holderRef: idempotencyKey, now: new Date() })
    }
  })
  return { db, carts: dbCart(db), checkout, hold }
}

export type Shop = Awaited<ReturnType<typeof createShop>>
