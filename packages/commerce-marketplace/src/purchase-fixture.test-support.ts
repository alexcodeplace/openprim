import { asc, eq, inArray, sql } from 'drizzle-orm'
import { boolean, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { createPgliteClient } from '@openprim/db/pglite'
import { pushSchema as pushCatalog, product, variant, variantPrice } from '@openprim/commerce-catalog'
import { pushSchema as pushInventory, setInventory } from '@openprim/commerce-inventory'
import { pushSchema as pushOrders, order } from '@openprim/commerce-orders'
import { pushOrderFinanceSchema } from '@openprim/commerce-orders/finance'
import { pushSchema as pushFulfillment, type Address } from '@openprim/commerce-fulfillment'
import { pushManualSchema } from '@openprim/commerce-fulfillment/manual'
import { pushSchema as pushPromotions } from '@openprim/commerce-promotions'
import { pushAccountsSchema } from '@openprim/ledger/accounts'
import { pushProgramsSchema } from '@openprim/affiliate/programs'
import { pushProgramConversionsSchema } from '@openprim/affiliate/conversions'
import { pushWelcomeSchema, type WelcomeSignupReader } from '@openprim/affiliate/welcome'
import type { AdapterConfig } from '@openprim/affiliate/fraud'
import { purchaseDbSchema, pushPurchaseSchema, type PurchaseComposition, type PreparePurchaseInput,
  type PurchaseAttributionFacts, type PurchaseDbSchema } from './purchase.js'
import type { ShippingService } from '@openprim/commerce-fulfillment/shipping'

export const BUYER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
export const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
export const OWNER_A = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
export const OWNER_B = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
export const VENDOR_A = '11111111-1111-4111-8111-111111111111'
export const VENDOR_B = '22222222-2222-4222-8222-222222222222'
export const PRODUCT_A = '33333333-3333-4333-8333-333333333333'
export const PRODUCT_B = '44444444-4444-4444-8444-444444444444'
export const SKU_A = '55555555-5555-4555-8555-555555555555'
export const SKU_B = '66666666-6666-4666-8666-666666666666'
export const REFERRER = '77777777-7777-4777-8777-777777777777'
export const address: Address = { name: 'Buyer Example', line1: '10 Example Road', city: 'Example City', postalCode: '12345', country: 'US' }
type StoredService = Omit<ShippingService, 'amountMinor' | 'freeThresholdMinor'> & { amountMinor: string; freeThresholdMinor: string | null }
export const customer = pgTable('purchase_test_customer', {
  id: uuid('id').primaryKey(), status: text('status').$type<'active' | 'suspended' | 'closed'>().notNull(),
  member: boolean('member').notNull(), phone: text('phone'), canonicalEmail: text('canonical_email'), visitor: text('visitor'),
})
export const seller = pgTable('purchase_test_seller', {
  id: uuid('id').primaryKey(), ownerId: uuid('owner_id').notNull(), status: text('status').$type<'pending' | 'approved' | 'suspended'>().notNull(),
  origin: jsonb('origin').$type<Address>().notNull(), services: jsonb('services').$type<StoredService[]>().notNull(),
})
export const screeningSettings = pgTable('purchase_test_screening', { id: text('id').primaryKey(), config: jsonb('config').$type<Record<string, AdapterConfig>>().notNull() })
export const signupRecord = pgTable('purchase_test_signup', {
  userId: uuid('user_id').primaryKey(), eventId: text('event_id').notNull(), receiptId: uuid('receipt_id'), visitorRef: text('visitor_ref'),
  email: text('email').notNull(), phone: text('phone'), botScore: integer('bot_score'),
  createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
})
export type PurchaseFixtureSchema = PurchaseDbSchema & { customer: typeof customer; seller: typeof seller; screeningSettings: typeof screeningSettings; signupRecord: typeof signupRecord }
export const purchaseFixtureSchema: PurchaseFixtureSchema = { ...purchaseDbSchema, customer, seller, screeningSettings, signupRecord }
export type PurchaseFixtureDb = ReturnType<typeof createPgliteClient<PurchaseFixtureSchema>>
export const signupReader: WelcomeSignupReader<PurchaseFixtureSchema> = {
  async readSignup(tx, userId) {
    const [user] = await tx.select().from(customer).where(eq(customer.id, userId)).for('update')
    if (!user) return null
    const [event] = await tx.select().from(signupRecord).where(eq(signupRecord.userId, userId)).for('update')
    return event ? { userId, signupEventId: event.eventId, createdAt: event.createdAt, receiptId: event.receiptId,
      visitorRef: event.visitorRef, email: event.email, phone: event.phone, cfBotScore: event.botScore } : null
  },
}
export function deps(): PurchaseComposition<PurchaseFixtureSchema> {
  return {
    customers: { async lockCustomer(tx, id) {
      const [row] = await tx.select().from(customer).where(eq(customer.id, id)).for('update')
      return row ? { userId: row.id, status: row.status, isMember: row.member } : null
    } },
    vendors: { async lockVendors(tx, ids) {
      const rows = await tx.select().from(seller).where(inArray(seller.id, [...ids])).orderBy(asc(seller.id)).for('update')
      return rows.map(row => ({ vendorId: row.id, ownerUserId: row.ownerId, status: row.status,
        merchandiseFeeBasisPoints: 2000, shippingFeeBasisPoints: 0, origin: structuredClone(row.origin), shippingOriginCountry: row.origin.country,
        services: row.services.map(service => ({ ...service, amountMinor: BigInt(service.amountMinor),
          freeThresholdMinor: service.freeThresholdMinor === null ? null : BigInt(service.freeThresholdMinor) })) }))
    } },
    tax: { async resolve(_tx, input) {
      if (!['US', 'DE'].includes(input.destinationCountry)) throw new Error('Unsupported fixture tax region')
      return { rate: { basisPoints: 1000, jurisdiction: `fixture-${input.destinationCountry}`, ruleRef: 'test-rule-v1' }, collector: 'platform' }
    } },
    markets: [{ key: 'default', version: 'market-v1', currency: 'USD', priceMode: 'exclusive', destinationCountries: ['US'],
      holdSeconds: 900, provider: 'fixture', creditPurposes: ['referral-credit'], programKeys: [] }],
    programs: [], commission: { resolve(input) {
      if (input.context.programKey !== 'partners' || input.context.policyVersion !== 'partners-v1') throw new Error('Unknown explicit policy')
      return input.amountPaidMinor * 2n / 100n
    } },
    fraudHost(tx) { return {
      async findExistingUserIdByEmailCanonical(email) { return (await tx.select().from(customer).where(eq(customer.canonicalEmail, email)))[0]?.id },
      async listReferrerCardFingerprints() { return [] },
      async getUserCardFingerprint() { return null },
      async countDistinctReferrersForRefereeCardFingerprint() { return 0 },
      async getPurchaseCreatedAt(id) {
        const [row] = await tx.select({ createdAt: order.createdAt }).from(order).where(eq(order.id, id)).limit(1)
        return row ? new Date(row.createdAt) : null
      },
      async getUserIdentityRingFields(id) { const [row] = await tx.select().from(customer).where(eq(customer.id, id)); return row ? { phoneIndex: row.phone, emailCanonicalIndex: row.canonicalEmail } : null },
      async getUserPhoneIndex(id) { return (await tx.select().from(customer).where(eq(customer.id, id)))[0]?.phone },
      async countSignupsByEmailDomainInWindow() { return 0 },
      async getLinkConversionStats() { return { clicks: 0, conversions: 0 } },
      async getPhoneBlindIndexes(ids) { return tx.select({ userId: customer.id, phoneBlindIndex: customer.phone }).from(customer).where(inArray(customer.id, ids)) },
      async getFraudConfig() { return (await tx.select().from(screeningSettings).where(eq(screeningSettings.id, 'policy')))[0]?.config ?? null },
      async getUserVisitorReference(id) { return (await tx.select().from(customer).where(eq(customer.id, id)))[0]?.visitor ?? null },
    } },
  }
}
export const attribution: PurchaseAttributionFacts = { visitorRef: 'fixture_visitor_entropy_reference_001', receipts: [] }
export function request(operationId = 'purchase-one'): PreparePurchaseInput {
  return { operationId, market: 'default', lines: [{ variantId: SKU_A, quantity: 1 }, { variantId: SKU_B, quantity: 1 }],
    destinationCountry: 'US', address: structuredClone(address),
    deliveries: [{ vendorId: VENDOR_A, serviceId: 'standard' }, { vendorId: VENDOR_B, serviceId: 'standard' }], promotion: null, credit: null }
}
export async function makePurchaseFixture(): Promise<PurchaseFixtureDb> {
  const db = createPgliteClient({ schema: purchaseFixtureSchema })
  await pushCatalog(db); await pushInventory(db); await pushOrders(db); await pushAccountsSchema(db)
  await pushOrderFinanceSchema(db); await pushPromotions(db)
  await pushFulfillment(db); await pushManualSchema(db)
  const statements = [
    sql`CREATE TABLE purchase_test_customer (id uuid PRIMARY KEY, status text NOT NULL, member boolean NOT NULL,
      phone text, canonical_email text, visitor text)`,
    sql`CREATE TABLE purchase_test_screening (id text PRIMARY KEY, config jsonb NOT NULL)`,
    sql`CREATE TABLE purchase_test_signup (user_id uuid PRIMARY KEY REFERENCES purchase_test_customer(id), event_id text UNIQUE NOT NULL, receipt_id uuid, visitor_ref text, email text NOT NULL, phone text, bot_score integer, created_at timestamptz(3) NOT NULL DEFAULT now())`,
    sql`CREATE TABLE purchase_test_seller (id uuid PRIMARY KEY, owner_id uuid NOT NULL, status text NOT NULL, origin jsonb NOT NULL, services jsonb NOT NULL)`,
    sql`CREATE TABLE affiliate_enrollments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL UNIQUE,
      status text NOT NULL, commission_pct integer, enrolled_at timestamptz NOT NULL DEFAULT now(), suspended_at timestamptz, suspended_reason text,
      stripe_account_id text UNIQUE, stripe_status text NOT NULL DEFAULT 'none', stripe_payouts_enabled boolean NOT NULL DEFAULT false,
      stripe_updated_at timestamptz, tos_accepted_at timestamptz NOT NULL, tos_version text NOT NULL)`,
    sql`CREATE TABLE referral_links (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_user_id uuid NOT NULL, code text NOT NULL UNIQUE,
      kind text NOT NULL DEFAULT 'referral', commission_pct_override integer, commission_window_days_override integer,
      active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now())`,
    sql`CREATE TABLE referrals (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), referrer_user_id uuid NOT NULL,
      referee_user_id uuid NOT NULL UNIQUE, link_id uuid NOT NULL, kind text NOT NULL, status text NOT NULL DEFAULT 'pending',
      qualified_at timestamptz, clicked_at timestamptz, commission_pct integer, commission_window_ends_at timestamptz,
      commission_orders_remaining integer, referee_promo_code_id uuid, quarantined_at timestamptz,
      visitor_id_referrer text, visitor_id_referee text, ip_hash_referee text, created_at timestamptz NOT NULL DEFAULT now())`,
    sql`CREATE TABLE fraud_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, referral_id uuid,
      decision_point text NOT NULL, adapter text NOT NULL, action text NOT NULL, codes text[] NOT NULL DEFAULT '{}',
      detail jsonb, resolved_by uuid, resolved_at timestamptz, ts timestamptz NOT NULL DEFAULT now())`,
    sql`CREATE TABLE outbox (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), aggregate_type text NOT NULL, aggregate_id text NOT NULL,
      event_type text NOT NULL, payload jsonb NOT NULL, processed_at timestamptz, failed_at timestamptz,
      retry_count integer NOT NULL DEFAULT 0, last_error text, created_at timestamptz NOT NULL DEFAULT now())`,
  ]
  for (const statement of statements) await db.execute(statement)
  await pushProgramsSchema(db); await pushProgramConversionsSchema(db); await pushWelcomeSchema(db); await pushPurchaseSchema(db)
  return db
}
export async function resetPurchaseFixture(db: PurchaseFixtureDb): Promise<void> {
  await db.execute(sql`TRUNCATE purchase_program_budget, purchase_program, purchase_delivery, purchase_line, purchase_session,
    order_finance_refund_item, order_finance_refund, order_finance_item, order_finance, refund_intent, order_line, vendor_split, order_step, "order",
    stock_reservation, inventory_item, promo_reservation_line, promo_reservation, promo_recipient, promo_user_usage, promo,
    affiliate_program_conversion_line, affiliate_program_conversion, affiliate_program_buyer_usage, affiliate_welcome_review, affiliate_welcome_grant,
    affiliate_program_click, affiliate_program_terms, affiliate_enrollments, referral_links, referrals, fraud_events,
    ledger_account, ledger_entries, wallet_balances, wallet_vesting, ledger_entry_vesting,
    manual_shipment_event, manual_shipment, shipment, outbox, variant_price, variant, product_category, product,
    purchase_test_signup, purchase_test_customer, purchase_test_seller, purchase_test_screening CASCADE`)
  await db.insert(screeningSettings).values({ id: 'policy', config: {
    'email-canonical': { enabled: false }, 'email-disposable': { enabled: false },
    'phone-linetype': { enabled: false }, 'email-catchall-domain': { enabled: false },
    'bot-signup': { enabled: false }, 'ip-reputation': { enabled: false },
    'ip-cluster': { enabled: true }, 'velocity-conversion': { enabled: true },
    'phone-required-earn': { enabled: true }, 'identity-ring': { enabled: true },
    'payment-instrument': { enabled: true }, 'device-fingerprint': { enabled: true },
  } })
  for (const id of [BUYER, OTHER, OWNER_A, OWNER_B, REFERRER]) await db.insert(customer).values({ id, status: 'active', member: false,
    phone: `verified-${id}`, canonicalEmail: `email-${id}`, visitor: `visitor-${id}` })
  for (const [id, ownerId, amount] of [[VENDOR_A, OWNER_A, '100'], [VENDOR_B, OWNER_B, '0']] as const) {
    await db.insert(seller).values({ id, ownerId, status: 'approved', origin: { ...address, name: 'Seller Origin' }, services: [
      { id: 'standard', method: 'delivery', vendorId: id, currency: 'USD', priceMode: 'exclusive', amountMinor: amount, freeThresholdMinor: null, countries: ['US'] },
      { id: 'pickup', method: 'pickup', vendorId: id, currency: 'USD', priceMode: 'exclusive', amountMinor: '0', freeThresholdMinor: null, countries: ['US'], pickupLocationId: `pickup_${id}` },
    ] })
  }
  for (const [productId, variantId, vendorId, amount] of [[PRODUCT_A, SKU_A, VENDOR_A, 1000n], [PRODUCT_B, SKU_B, VENDOR_B, 500n]] as const) {
    await db.insert(product).values({ id: productId, vendorId, kind: 'physical', slug: `product-${productId}`, title: `Product ${productId}`, status: 'active' })
    await db.insert(variant).values({ id: variantId, productId, sku: `SKU-${variantId}`, status: 'active' })
    await db.insert(variantPrice).values({ variantId, currency: 'USD', amount, priceMode: 'exclusive' })
    await db.transaction(tx => setInventory(tx, { skuId: variantId, quantityTotal: 10, vendorId }))
  }
}
