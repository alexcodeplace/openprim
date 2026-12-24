import assert from 'node:assert/strict'
import { asc, eq, inArray, sql } from 'drizzle-orm'
import { boolean, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { pushSchema as catalogMigration, product, variant, variantPrice } from '@openprim/commerce-catalog'
import { pushSchema as inventoryMigration, setInventory } from '@openprim/commerce-inventory'
import { pushSchema as ordersMigration, order } from '@openprim/commerce-orders'
import { pushOrderFinanceSchema } from '@openprim/commerce-orders/finance'
import { pushSchema as fulfillmentMigration } from '@openprim/commerce-fulfillment'
import { pushManualSchema } from '@openprim/commerce-marketplace/manual'
import { pushSchema as promotionsMigration } from '@openprim/commerce-promotions'
import { pushAccountsSchema } from '@openprim/ledger/accounts'
import { pushProgramsSchema, createProgramLink, recordProgramClick } from '@openprim/commerce-marketplace/programs'
import { pushProgramConversionsSchema } from '@openprim/commerce-marketplace/conversions'
import { pushWelcomeSchema, issueReferralWelcome } from '@openprim/commerce-marketplace/welcome'
import { purchaseDbSchema, pushPurchaseSchema } from '@openprim/commerce-marketplace/purchase'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'

const clientIdentity = pgTable('purchase_proof_client', {
  id: uuid('id').primaryKey(), enabled: boolean('enabled').notNull(), member: boolean('member').notNull(),
  phone: text('phone'), email: text('email'), browserRef: text('browser_ref'),
})
const supplier = pgTable('purchase_proof_supplier', {
  id: uuid('id').primaryKey(), owner: uuid('owner').notNull(), enabled: boolean('enabled').notNull(), settings: jsonb('settings').notNull(),
})
const screening = pgTable('purchase_proof_screening', { id: text('id').primaryKey(), config: jsonb('config').notNull() })
const registration = pgTable('purchase_proof_registration', {
  userId: uuid('user_id').primaryKey(), eventId: text('event_id').notNull(), receiptId: uuid('receipt_id').notNull(), visitorRef: text('visitor_ref').notNull(),
  email: text('email').notNull(), createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
})
export const nativeSchema = { ...purchaseDbSchema, clientIdentity, supplier, screening, registration }
export const origin = { name: 'Native Supplier', line1: '20 Warehouse Street', city: 'Fixture City', postalCode: '', country: 'DE' }
export const visitor = { visitorRef: 'native_purchase_visitor_entropy_001', receipts: [] }
export function composition() {
  return {
    customers: { async lockCustomer(tx, id) {
      const [row] = await tx.select().from(clientIdentity).where(eq(clientIdentity.id, id)).for('update')
      return row ? { userId: row.id, status: row.enabled ? 'active' : 'suspended', isMember: row.member } : null
    } },
    vendors: { async lockVendors(tx, ids) {
      const rows = await tx.select().from(supplier).where(inArray(supplier.id, ids)).orderBy(asc(supplier.id)).for('update')
      return rows.map(row => ({ vendorId: row.id, ownerUserId: row.owner, status: row.enabled ? 'approved' : 'suspended',
        merchandiseFeeBasisPoints: row.settings.feeBps, shippingFeeBasisPoints: 0,
        origin: structuredClone(origin), shippingOriginCountry: origin.country,
        services: [
          { id: 'delivery', method: 'delivery', vendorId: row.id, currency: 'EUR', priceMode: 'inclusive', amountMinor: BigInt(row.settings.deliveryMinor), freeThresholdMinor: null, countries: ['DE'] },
          { id: 'collect', method: 'pickup', vendorId: row.id, currency: 'EUR', priceMode: 'inclusive', amountMinor: 0n, freeThresholdMinor: null, countries: ['DE'], pickupLocationId: 'native_collection' },
        ] }))
    } },
    tax: { async resolve(_tx, request) {
      if (request.destinationCountry !== 'DE' || request.currency !== 'EUR') throw new Error('Unsupported explicit test policy')
      return { rate: { basisPoints: 1900, jurisdiction: 'artificial-native-region', ruleRef: 'native-test-rule-v1' }, collector: 'platform' }
    } },
    markets: [{ key: 'native', version: 'native-v1', currency: 'EUR', priceMode: 'inclusive', destinationCountries: ['DE'],
      holdSeconds: 900, provider: 'native-receipts', creditPurposes: ['customer-credit'], programKeys: [] }],
    programs: [], commission: { resolve({ amountPaidMinor }) { return amountPaidMinor / 100n } },
    fraudHost(tx) { return {
      async findExistingUserIdByEmailCanonical(value) { return (await tx.select().from(clientIdentity).where(eq(clientIdentity.email, value)))[0]?.id },
      async listReferrerCardFingerprints() { return [] }, async getUserCardFingerprint() { return null },
      async countDistinctReferrersForRefereeCardFingerprint() { return 0 },
      async getPurchaseCreatedAt(id) {
        const [row] = await tx.select({ createdAt: order.createdAt }).from(order).where(eq(order.id, id)).limit(1)
        if (!row) return null
        assert.ok(row.createdAt instanceof Date && Number.isFinite(row.createdAt.getTime()))
        return row.createdAt
      },
      async getUserIdentityRingFields(id) { const [row] = await tx.select().from(clientIdentity).where(eq(clientIdentity.id, id)); return row ? { phoneIndex: row.phone, emailCanonicalIndex: row.email } : null },
      async getUserPhoneIndex(id) { return (await tx.select().from(clientIdentity).where(eq(clientIdentity.id, id)))[0]?.phone },
      async countSignupsByEmailDomainInWindow() { return 0 }, async getLinkConversionStats() { return { clicks: 0, conversions: 0 } },
      async getPhoneBlindIndexes(ids) { return tx.select({ userId: clientIdentity.id, phoneBlindIndex: clientIdentity.phone }).from(clientIdentity).where(inArray(clientIdentity.id, ids)) },
      async getFraudConfig() { return (await tx.select().from(screening).where(eq(screening.id, 'native')))[0]?.config ?? null },
      async getUserVisitorReference(id) { return (await tx.select().from(clientIdentity).where(eq(clientIdentity.id, id)))[0]?.browserRef ?? null },
    } },
  }
}
export async function nativePurchaseFixture() {
  return startNativeProofDatabase(nativeSchema, async db => {
    await catalogMigration(db); await inventoryMigration(db); await ordersMigration(db); await pushAccountsSchema(db)
    await pushOrderFinanceSchema(db); await promotionsMigration(db)
    await fulfillmentMigration(db); await pushManualSchema(db)
    const statements = [
      sql`CREATE TABLE purchase_proof_client (id uuid PRIMARY KEY, enabled boolean NOT NULL, member boolean NOT NULL, phone text, email text, browser_ref text)`,
      sql`CREATE TABLE purchase_proof_supplier (id uuid PRIMARY KEY, owner uuid NOT NULL, enabled boolean NOT NULL, settings jsonb NOT NULL)`,
      sql`CREATE TABLE purchase_proof_screening (id text PRIMARY KEY, config jsonb NOT NULL)`,
      sql`CREATE TABLE purchase_proof_registration (user_id uuid PRIMARY KEY REFERENCES purchase_proof_client(id), event_id text UNIQUE NOT NULL, receipt_id uuid NOT NULL, visitor_ref text NOT NULL, email text NOT NULL, created_at timestamptz(3) NOT NULL DEFAULT now())`,
      sql`CREATE TABLE purchase_proof_receipt (id text PRIMARY KEY, order_id uuid NOT NULL, provider text NOT NULL,
        amount_minor bigint NOT NULL, currency text NOT NULL, settled_at timestamptz(3) NOT NULL)`,
      sql`CREATE TABLE affiliate_enrollments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL UNIQUE,
        status text NOT NULL, commission_pct integer, enrolled_at timestamptz NOT NULL DEFAULT now(), suspended_at timestamptz, suspended_reason text,
        stripe_account_id text UNIQUE, stripe_status text NOT NULL DEFAULT 'none', stripe_payouts_enabled boolean NOT NULL DEFAULT false,
        stripe_updated_at timestamptz, tos_accepted_at timestamptz NOT NULL, tos_version text NOT NULL)`,
      sql`CREATE TABLE referral_links (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_user_id uuid NOT NULL, code text NOT NULL UNIQUE,
        kind text NOT NULL DEFAULT 'referral', commission_pct_override integer, commission_window_days_override integer,
        active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now())`,
      sql`CREATE TABLE referrals (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), referrer_user_id uuid NOT NULL,
        referee_user_id uuid NOT NULL UNIQUE, link_id uuid NOT NULL, kind text NOT NULL DEFAULT 'referral', status text NOT NULL DEFAULT 'pending',
        qualified_at timestamptz, clicked_at timestamptz, commission_pct integer, commission_window_ends_at timestamptz,
        commission_orders_remaining integer, referee_promo_code_id uuid, quarantined_at timestamptz,
        ip_hash_referee text, visitor_id_referrer text, visitor_id_referee text, created_at timestamptz NOT NULL DEFAULT now())`,
      sql`CREATE TABLE fraud_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, referral_id uuid,
        decision_point text NOT NULL, adapter text NOT NULL, action text NOT NULL, codes text[] NOT NULL DEFAULT '{}',
        detail jsonb, resolved_by uuid, resolved_at timestamptz, ts timestamptz NOT NULL DEFAULT now())`,
      sql`CREATE TABLE outbox (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), aggregate_type text NOT NULL, aggregate_id text NOT NULL,
        event_type text NOT NULL, payload jsonb NOT NULL, processed_at timestamptz, failed_at timestamptz,
        retry_count integer NOT NULL DEFAULT 0, last_error text, created_at timestamptz NOT NULL DEFAULT now())`,
    ]
    for (const statement of statements) await db.execute(statement)
    await pushProgramsSchema(db); await pushProgramConversionsSchema(db); await pushWelcomeSchema(db); await pushPurchaseSchema(db)
    await db.insert(screening).values({ id: 'native', config: {
      'email-canonical': { enabled: false }, 'email-disposable': { enabled: false }, 'phone-linetype': { enabled: false },
      'email-catchall-domain': { enabled: false }, 'bot-signup': { enabled: false }, 'ip-reputation': { enabled: false },
      'ip-cluster': { enabled: true }, 'velocity-conversion': { enabled: true }, 'phone-required-earn': { enabled: true },
      'identity-ring': { enabled: true }, 'payment-instrument': { enabled: true }, 'device-fingerprint': { enabled: true },
    } })
  })
}
export async function client(db) {
  const id = crypto.randomUUID()
  await db.insert(clientIdentity).values({ id, enabled: true, member: false, phone: `verified-${id}`, email: `canonical-${id}`, browserRef: `browser-${id}` })
  return { userId: id, capabilities: [] }
}
export async function listing(db, stock = 8, amount = 1190n) {
  const owner = await client(db), vendorId = crypto.randomUUID(), productId = crypto.randomUUID(), variantId = crypto.randomUUID()
  await db.insert(supplier).values({ id: vendorId, owner: owner.userId, enabled: true, settings: { feeBps: 2000, deliveryMinor: '119' } })
  await db.insert(product).values({ id: productId, vendorId, kind: 'physical', slug: `native-${productId}`, title: 'Original native item', status: 'active' })
  await db.insert(variant).values({ id: variantId, productId, sku: `native-${variantId}`, status: 'active' })
  await db.insert(variantPrice).values({ variantId, currency: 'EUR', amount, priceMode: 'inclusive' })
  await db.transaction(tx => setInventory(tx, { skuId: variantId, vendorId, quantityTotal: stock }))
  return { vendorId, productId, variantId, owner }
}
export function input(listings, operationId = crypto.randomUUID()) {
  return { operationId, market: 'native', lines: listings.map(item => ({ variantId: item.variantId, quantity: 1 })),
    destinationCountry: 'DE', address: { ...origin, name: 'Native Buyer' },
    deliveries: listings.map(item => ({ vendorId: item.vendorId, serviceId: 'delivery' })), promotion: null, credit: null }
}

export async function registeredFriend(db, referrer) {
  const visitorRef = `native_signup_${crypto.randomUUID()}`
  const link = await db.transaction(tx => createProgramLink(tx, referrer, { operationId: crypto.randomUUID(),
    programKey: 'native-friends', kind: 'referral', targetPath: '/register' }))
  const click = await db.transaction(tx => recordProgramClick(tx, { code: link.code, operationId: crypto.randomUUID(), visitorRef, windowSeconds: 86400,
    security: { ipHash: '0011223344556677', refererUrl: 'https://publisher.example/friend', userAgent: 'NativeCustomer', country: 'DE',
      secFetch: { secFetchMode: 'navigate', secFetchDest: 'document', secFetchSite: 'cross-site' },
      settings: { allowedCountries: ['DE'], brandKeywordBlocklist: [], disallowedRefererHosts: [], couponDomains: [] } } }))
  if (!click.accepted) throw new Error('Expected actual native signup attribution')
  const policy = { programKey: 'native-friends', version: 'original-v1', kind: 'referral', currency: 'EUR', attributionModel: 'last-click',
    firstPurchaseOnly: true, maxOrdersPerBuyer: 1, earningWindowSeconds: 604800, accountPurpose: 'customer-credit', accountKind: 'credit',
    maturityAnchor: 'paid', holdSeconds: 0, withdrawalAnchor: 'never', withdrawalDelaySeconds: 0 }
  return db.transaction(async tx => {
    const buyer = await client(tx)
    await tx.insert(registration).values({ userId: buyer.userId, eventId: `registered-${buyer.userId}`, receiptId: click.receiptId, visitorRef, email: `${buyer.userId}@example.com` })
    const source = { async readSignup(scoped, userId) {
      const [person] = await scoped.select().from(clientIdentity).where(eq(clientIdentity.id, userId)).for('update')
      const [event] = await scoped.select().from(registration).where(eq(registration.userId, userId)).for('update')
      return person && event ? { userId, signupEventId: event.eventId, createdAt: event.createdAt, receiptId: event.receiptId,
        visitorRef: event.visitorRef, email: event.email, phone: null, cfBotScore: 99 } : null
    } }
    const grant = await issueReferralWelcome(tx, { source, fraudHost: composition().fraudHost }, buyer, { userId: buyer.userId,
      policy: { programKey: 'native-friends', version: 'native-welcome-v1', currency: 'EUR', amountMinor: 100n,
        validForSeconds: 86400, signupWindowSeconds: 3600, attributionModel: 'last-click', reward: policy } })
    return { buyer, grant, policy }
  })
}
