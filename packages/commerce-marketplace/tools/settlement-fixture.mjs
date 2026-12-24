import assert from 'node:assert/strict'
import { sql } from 'drizzle-orm'
import { pushSchema as catalogSchema } from '@openprim/commerce-catalog'
import { pushSchema as inventorySchema } from '@openprim/commerce-inventory'
import { pushSchema as ordersSchema } from '@openprim/commerce-orders'
import { pushOrderFinanceSchema, getOrderFinance, requestOrderRefund, claimOrderRefundDispatch } from '@openprim/commerce-orders/finance'
import { pushSchema as fulfillmentSchema } from '@openprim/commerce-fulfillment'
import { pushManualSchema } from '@openprim/commerce-marketplace/manual'
import { pushSchema as promotionsSchema } from '@openprim/commerce-promotions'
import { pushAccountsSchema } from '@openprim/ledger/accounts'
import { pushProgramsSchema } from '@openprim/commerce-marketplace/programs'
import { pushProgramConversionsSchema } from '@openprim/commerce-marketplace/conversions'
import { pushWelcomeSchema } from '@openprim/commerce-marketplace/welcome'
import { migrateReviewedPayoutFunding } from '@openprim/affiliate/payouts'
import { pushPurchaseSchema, preparePurchase, claimPurchaseCharge, recordPurchaseOutcome,
  advancePurchaseShipment, recordPurchaseRefundOutcome } from '@openprim/commerce-marketplace/purchase'
import { pushSchema as marketplaceSchema } from '@openprim/commerce-marketplace'
import { createVendorListing } from '@openprim/commerce-marketplace/listings'
import { applySeller, configureSellerShipping, configureSellerTerms, reviewSeller,
  createMarketplaceVendorReader, pushMarketplaceSettlementSchema } from '@openprim/commerce-marketplace/settlement'

export const ADMIN = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
export const admin = { userId: ADMIN, capabilities: ['orders.manage', 'vendors.manage', 'affiliate.manage'] }
export const origin = { name: 'Original Seller', line1: 'Warehouse 12', city: 'Test City', postalCode: '', country: 'DE' }
export const attribution = { visitorRef: 'marketplace_settlement_fixture_visitor_01', receipts: [] }
function rows(value) { return Array.isArray(value) ? value : value.rows }
export function composition() {
  return {
    customers: { async lockCustomer(tx, userId) {
      const [row] = rows(await tx.execute(sql`SELECT id, status, member FROM settlement_fixture_customer WHERE id=${userId}::uuid FOR UPDATE`))
      return row ? { userId: row.id, status: row.status, isMember: row.member } : null
    } },
    vendors: createMarketplaceVendorReader(),
    tax: { async resolve(_tx, input) {
      if (input.currency !== 'EUR' || input.destinationCountry !== 'DE') throw new Error('Unsupported explicit fixture region')
      return { rate: { basisPoints: 1900, jurisdiction: 'synthetic-fixture', ruleRef: 'fixture-v1' }, collector: 'platform' }
    } },
    markets: [{ key: 'market', version: 'market-v1', currency: 'EUR', priceMode: 'inclusive', destinationCountries: ['DE'],
      holdSeconds: 900, provider: 'fixture-rail', creditPurposes: ['referral-credit'], programKeys: [] }],
    programs: [], commission: { resolve() { throw new Error('No program configured in this seller-only fixture') } },
    fraudHost() { throw new Error('No referral program should request a fraud verdict in this fixture') },
  }
}
export async function setup(db) {
  await catalogSchema(db); await inventorySchema(db); await ordersSchema(db); await pushAccountsSchema(db)
  await pushOrderFinanceSchema(db); await fulfillmentSchema(db); await pushManualSchema(db)
  await promotionsSchema(db); await marketplaceSchema(db)
  const statements = [
    sql`CREATE TABLE settlement_fixture_customer (id uuid PRIMARY KEY, status text NOT NULL DEFAULT 'active', member boolean NOT NULL DEFAULT false)`,
    sql`CREATE TABLE settlement_fixture_payment (order_id uuid PRIMARY KEY, provider text NOT NULL, ref text NOT NULL UNIQUE,
      amount_minor bigint NOT NULL, currency text NOT NULL, settled_at timestamptz(3) NOT NULL)`,
    sql`CREATE TABLE affiliate_enrollments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL UNIQUE,
      status text NOT NULL, commission_pct integer, enrolled_at timestamptz NOT NULL DEFAULT now(), suspended_at timestamptz, suspended_reason text,
      stripe_account_id text UNIQUE, stripe_status text NOT NULL DEFAULT 'none', stripe_payouts_enabled boolean NOT NULL DEFAULT false,
      stripe_updated_at timestamptz, tos_accepted_at timestamptz NOT NULL, tos_version text NOT NULL)`,
    sql`CREATE TABLE referral_links (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_user_id uuid NOT NULL, code text NOT NULL UNIQUE,
      kind text NOT NULL DEFAULT 'referral', commission_pct_override integer, commission_window_days_override integer,
      active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now())`,
    sql`CREATE TABLE referrals (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), referrer_user_id uuid NOT NULL, referee_user_id uuid NOT NULL UNIQUE,
      link_id uuid NOT NULL, kind text NOT NULL DEFAULT 'referral', status text NOT NULL DEFAULT 'pending', qualified_at timestamptz, clicked_at timestamptz,
      commission_pct integer, commission_window_ends_at timestamptz, commission_orders_remaining integer, referee_promo_code_id uuid,
      quarantined_at timestamptz, ip_hash_referee text, visitor_id_referrer text, visitor_id_referee text, created_at timestamptz NOT NULL DEFAULT now())`,
    sql`CREATE TABLE fraud_events (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, referral_id uuid,
      decision_point text NOT NULL, adapter text NOT NULL, action text NOT NULL, codes text[] NOT NULL DEFAULT '{}', detail jsonb,
      resolved_by uuid, resolved_at timestamptz, ts timestamptz NOT NULL DEFAULT now())`,
    sql`CREATE TABLE outbox (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), aggregate_type text NOT NULL, aggregate_id text NOT NULL,
      event_type text NOT NULL, payload jsonb NOT NULL, processed_at timestamptz, failed_at timestamptz,
      retry_count integer NOT NULL DEFAULT 0, last_error text, created_at timestamptz NOT NULL DEFAULT now())`,
    sql`CREATE TABLE affiliate_entries (entry_id uuid PRIMARY KEY REFERENCES ledger_entries(id))`,
    sql`CREATE TABLE affiliate_payouts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL,
      enrollment_id uuid NOT NULL REFERENCES affiliate_enrollments(id), amount_agorot bigint NOT NULL, status text NOT NULL,
      requested_at timestamptz NOT NULL DEFAULT now(), approved_at timestamptz, approved_by_user_id uuid, processing_at timestamptz,
      paid_at timestamptz, failed_at timestamptz, failure_reason text, stripe_transfer_id text UNIQUE, stripe_payout_id text UNIQUE,
      idempotency_key text NOT NULL UNIQUE, ledger_entry_id uuid UNIQUE REFERENCES affiliate_entries(entry_id))`,
    sql`CREATE UNIQUE INDEX affiliate_payouts_one_active_idx ON affiliate_payouts(user_id) WHERE status IN ('requested','approved','processing')`,
    sql`CREATE TABLE affiliate_payout_transfers (payout_id uuid PRIMARY KEY REFERENCES affiliate_payouts(id), provider text NOT NULL,
      currency text NOT NULL, recipient_kind text NOT NULL, recipient_id text NOT NULL, state text NOT NULL DEFAULT 'ready', provider_ref text,
      approval_mode text, approved_by text, approved_at timestamptz, attempted_at timestamptz, checked_at timestamptz, error_code text, UNIQUE(provider,provider_ref))`,
  ]
  for (const statement of statements) await db.execute(statement)
  await pushProgramsSchema(db); await pushProgramConversionsSchema(db); await pushWelcomeSchema(db); await pushPurchaseSchema(db)
  await migrateReviewedPayoutFunding(db); await pushMarketplaceSettlementSchema(db)
}
export async function reset(db) {
  await db.execute(sql`TRUNCATE seller_payout, seller_destination_current, seller_destination, seller_earning_item, seller_earning,
    seller_account_link, seller_review, seller_service, seller_term_rule, seller_profile, seller_terms, vendor,
    purchase_session, order_finance, refund_intent, "order", stock_reservation, inventory_item, promo,
    affiliate_payout_transfers, affiliate_payouts, affiliate_entries, affiliate_welcome_grant,
    affiliate_program_conversion, affiliate_program_buyer_usage, affiliate_program_click, affiliate_program_terms,
    affiliate_enrollments, referral_links, referrals, fraud_events, ledger_account, ledger_entries, wallet_balances, wallet_vesting, ledger_entry_vesting,
    shipment, outbox, product, settlement_fixture_customer, settlement_fixture_payment CASCADE`)
}
export async function customer(db) {
  const userId = crypto.randomUUID()
  await db.execute(sql`INSERT INTO settlement_fixture_customer(id) VALUES(${userId}::uuid)`)
  return { userId, capabilities: [] }
}
export function terms(vendorId, operationId = 'terms-v1', override = {}) {
  return { vendorId, operationId, merchandiseFeeBasisPoints: 2000, shippingFeeBasisPoints: 0,
    rules: [{ currency: 'EUR', holdSeconds: 0, withdrawalAnchor: 'confirmed', withdrawalDelaySeconds: 0, minimumPayoutMinor: 100n, ...override }] }
}
export async function listing(db, ruleOverride = {}) {
  const actor = await customer(db)
  const profile = await db.transaction(tx => applySeller(tx, actor, { operationId: 'application', name: 'Actual marketplace seller' }))
  await db.transaction(tx => configureSellerShipping(tx, actor, { origin, services: [
    { id: 'delivery', method: 'delivery', currency: 'EUR', priceMode: 'inclusive', amountMinor: 119n, freeThresholdMinor: null, countries: ['DE'] },
  ] }))
  const version = await db.transaction(tx => configureSellerTerms(tx, admin, terms(profile.vendorId, 'terms-v1', ruleOverride)))
  await db.transaction(tx => reviewSeller(tx, admin, { vendorId: profile.vendorId, operationId: 'approved', action: 'approve', reason: 'Fixture verified source' }))
  const slug = `seller-${profile.vendorId}`
  const item = await db.transaction(tx => createVendorListing(tx, actor, { product: { kind: 'physical', slug, title: 'Original seller product', status: 'active' },
    variants: [{ sku: slug, status: 'active', attributes: {}, prices: [{ currency: 'EUR', amount: 1190n, priceMode: 'inclusive' }], quantityTotal: 100 }] }))
  return { actor, vendorId: profile.vendorId, version, productId: item.product.id, variantId: item.product.variants[0].id }
}
export async function prepare(db, listings, buyer, config = composition()) {
  const actor = buyer ?? await customer(db)
  const purchase = await db.transaction(tx => preparePurchase(tx, config, actor, {
    operationId: crypto.randomUUID(), market: 'market', lines: listings.map(item => ({ variantId: item.variantId, quantity: 1 })),
    destinationCountry: 'DE', address: { ...origin, name: 'Actual Buyer' },
    deliveries: listings.map(item => ({ vendorId: item.vendorId, serviceId: 'delivery' })), promotion: null, credit: null,
  }, attribution))
  return { config, buyer: actor, purchase, listings }
}
export async function pay(db, context) {
  await db.transaction(tx => claimPurchaseCharge(tx, context.config, context.buyer, context.purchase.id))
  await db.execute(sql`INSERT INTO settlement_fixture_payment(order_id,provider,ref,amount_minor,currency,settled_at)
    VALUES (${context.purchase.orderId}::uuid,'fixture-rail',${`paid-${context.purchase.id}`},${context.purchase.externalMinor},'EUR',clock_timestamp())`)
  const [source] = rows(await db.execute(sql`SELECT provider,ref,amount_minor::text AS amount,currency,
    floor(extract(epoch FROM settled_at)*1000)::text AS millis FROM settlement_fixture_payment WHERE order_id=${context.purchase.orderId}::uuid`))
  assert.ok(source)
  const evidence = { kind: 'provider', provider: source.provider, providerRef: source.ref, amountMinor: BigInt(source.amount), currency: source.currency, settledAt: new Date(Number(source.millis)) }
  const purchase = await db.transaction(tx => recordPurchaseOutcome(tx, context.config, context.purchase.id, { kind: 'paid', evidence }))
  return { ...context, purchase, evidence }
}
export async function confirm(db, context, sellerIds = context.listings.map(item => item.vendorId)) {
  for (const parcel of context.purchase.shipments.filter(item => sellerIds.includes(item.vendorId))) {
    const owner = context.listings.find(item => item.vendorId === parcel.vendorId)
    assert.ok(owner)
    const seller = { ...owner.actor, vendorId: owner.vendorId }
    for (const command of [{ kind: 'dispatch' }, { kind: 'delivery-reported' }]) {
      await db.transaction(tx => advancePurchaseShipment(tx, context.config, seller,
        { purchaseId: context.purchase.id, shipmentId: parcel.shipmentId, operationId: command.kind, command }))
    }
    await db.transaction(tx => advancePurchaseShipment(tx, context.config, context.buyer,
      { purchaseId: context.purchase.id, shipmentId: parcel.shipmentId, operationId: 'received', command: { kind: 'confirm-receipt' } }))
  }
}
export async function refund(db, context, vendorId, operationId = crypto.randomUUID(), partialAmount) {
  const finance = await getOrderFinance(db, admin, context.purchase.orderId)
  assert.ok(finance)
  const selected = finance.items.filter(item => item.vendorId === vendorId && item.totalMinor > item.refundedMinor)
  assert.ok(selected.length)
  const items = partialAmount === undefined ? selected.map(item => ({ itemId: item.id, amountMinor: item.totalMinor - item.refundedMinor }))
    : [{ itemId: selected[0].id, amountMinor: partialAmount }]
  const original = await db.transaction(tx => requestOrderRefund(tx, admin, { orderId: context.purchase.orderId, operationId, items }))
  await db.transaction(tx => claimOrderRefundDispatch(tx, original.id))
  const outcome = { kind: 'refunded', provider: 'fixture-rail', providerRef: `refunded-${original.id}`, amountMinor: original.externalMinor, currency: 'EUR' }
  return db.transaction(tx => recordPurchaseRefundOutcome(tx, context.config, context.purchase.id, original.id, outcome))
}
