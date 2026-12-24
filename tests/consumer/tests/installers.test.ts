import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import { pushSchema as pushCart } from '@openprim/commerce-cart/store-db'
import { pushSchema as pushCatalog } from '@openprim/commerce-catalog'
import { pushSchema as pushCheckout } from '@openprim/commerce-checkout'
import { pushPaymentsSchema } from '@openprim/commerce-checkout/paypal'
import { pushSchema as pushFulfillment } from '@openprim/commerce-fulfillment'
import { pushSchema as pushCommerceInventory } from '@openprim/commerce-inventory'
import { pushSchema as pushMarketplace } from '@openprim/commerce-marketplace'
import { pushProgramConversionsSchema } from '@openprim/commerce-marketplace/conversions'
import { pushMarketplaceDocumentsSchema } from '@openprim/commerce-marketplace/documents'
import { pushManualSchema } from '@openprim/commerce-marketplace/manual'
import { pushProgramsSchema } from '@openprim/commerce-marketplace/programs'
import { pushPurchaseSchema } from '@openprim/commerce-marketplace/purchase'
import { pushMarketplaceSettlementSchema } from '@openprim/commerce-marketplace/settlement'
import { pushWelcomeSchema } from '@openprim/commerce-marketplace/welcome'
import { pushSchema as pushOrders } from '@openprim/commerce-orders'
import { pushOrderFinanceSchema } from '@openprim/commerce-orders/finance'
import { pushSchema as pushPromotions } from '@openprim/commerce-promotions'
import { pushReviewsSchema } from '@openprim/commerce-reviews'
import { pushSchema as pushInvoices } from '@openprim/invoicing'
import { pushSchema as pushInvoiceDocuments } from '@openprim/invoicing/documents'
import { pushSchema as pushIssuers } from '@openprim/invoicing/issuers'
import { pushSchema as pushJobs } from '@openprim/jobs'
import { pushSchema as pushOutbox } from '@openprim/jobs/outbox'
import { pushSchema as pushLedger } from '@openprim/ledger'
import { pushAccountsSchema } from '@openprim/ledger/accounts'
import { pushPostgresStorageSchema } from '@openprim/uploads/storage-postgres'
import { describe, expect, it } from 'vitest'
import { pushSchema as pushInventory } from '../../../packages/inventory/src/index.js'
import { pushSchema as pushMetering } from '../../../packages/metering/src/index.js'
import { pushSchema as pushTaxonomy } from '../../../packages/taxonomy/src/index.js'
import { pushSchema as pushVisits } from '../../../packages/visits/src/index.js'
import { pushSchema as pushWebhooks } from '../../../packages/webhooks/src/index.js'

const installers = {
  pushAccountsSchema, pushCart, pushCatalog, pushCheckout, pushCommerceInventory, pushFulfillment, pushInventory,
  pushInvoiceDocuments, pushInvoices, pushIssuers, pushJobs, pushLedger, pushManualSchema, pushMarketplace, pushMarketplaceDocumentsSchema,
  pushMarketplaceSettlementSchema, pushMetering, pushOrderFinanceSchema, pushOrders, pushOutbox, pushPaymentsSchema, pushPostgresStorageSchema,
  pushProgramConversionsSchema, pushProgramsSchema, pushPromotions, pushPurchaseSchema, pushReviewsSchema, pushTaxonomy, pushVisits, pushWebhooks, pushWelcomeSchema,
}

describe('servers that start at the same moment create their tables one after the other', () => {
  it.each(Object.entries(installers))('%s', async (_name, install) => {
    const dialect = new PgDialect()
    const asked: string[] = []
    const db = { execute: async (query: SQL) => { asked.push(dialect.sqlToQuery(query).sql); return [] } }
    await (install as (db: unknown) => Promise<void>)(db)
    const creating = asked.filter((text) => /\bCREATE (OR REPLACE |UNIQUE )*(TABLE|INDEX|FUNCTION|TRIGGER)\b/.test(text))
    expect(creating.length).toBeGreaterThan(0)
    // Without the lock, two servers can both find nothing there, and one of them fails.
    expect(creating.filter((text) => !text.includes('pg_advisory_xact_lock'))).toEqual([])
  })
})
