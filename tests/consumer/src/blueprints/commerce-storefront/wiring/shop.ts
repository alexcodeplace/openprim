/**
 * A shop with one seller. All tables are in one database, so an order, its payment and its delivery are saved together. In an app, `db` is
 * `neon(url, schema)` from `@openprim/db/neon`, for example, and Drizzle Kit makes the tables.
 */
import type { PaymentProvider } from '@openprim/billing'
import { billingSchema, dbIntents, pushSchema as pushBilling } from '@openprim/billing/store-db'
import { cartSchema, dbCart, pushSchema as pushCart } from '@openprim/commerce-cart/store-db'
import { catalogSchema, pushSchema as pushCatalog } from '@openprim/commerce-catalog'
import { checkoutDbSchema, pushSchema as pushCheckout, type CheckoutDeps } from '@openprim/commerce-checkout'
import { fulfillmentDbSchema, pushSchema as pushFulfillment } from '@openprim/commerce-fulfillment'
import { inventorySchema, pushSchema as pushInventory } from '@openprim/commerce-inventory'
import { pushSchema as pushOrders } from '@openprim/commerce-orders'
import { promotionsSchema, pushSchema as pushPromotions } from '@openprim/commerce-promotions'
import { pushReviewsSchema, reviewsSchema } from '@openprim/commerce-reviews'
import { createPgliteClient } from '@openprim/db/pglite'
import { jobsSchema, pushSchema as pushJobs } from '@openprim/jobs'
import { ledgerSchema, pushSchema as pushLedger } from '@openprim/ledger'
import { createFakeFulfillmentPorts } from './fulfillment.js'

const schema = {
  ...catalogSchema, ...cartSchema, ...inventorySchema, ...promotionsSchema, ...reviewsSchema,
  ...checkoutDbSchema, ...fulfillmentDbSchema, ...billingSchema, ...ledgerSchema, ...jobsSchema,
}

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
  }
  return { db, carts: dbCart(db), checkout }
}

export type Shop = Awaited<ReturnType<typeof createShop>>
