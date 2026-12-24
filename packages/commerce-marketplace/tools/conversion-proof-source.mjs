import assert from 'node:assert/strict'
import { and, eq, inArray, ne, or, sql } from 'drizzle-orm'
import { bigint, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { pushAccountsSchema } from '@openprim/ledger/accounts'
import { pushProgramsSchema } from '@openprim/commerce-marketplace/programs'
import { programConversionsSchema, pushProgramConversionsSchema } from '@openprim/commerce-marketplace/conversions'

export const users = pgTable('conversion_proof_user', {
  id: uuid('id').primaryKey(), phoneIndex: text('phone_index'), emailIndex: text('email_index'),
  visitorRef: text('visitor_ref'), createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
})
export const purchases = pgTable('conversion_proof_purchase', {
  id: text('id').primaryKey(), buyerUserId: uuid('buyer_user_id').notNull(), currency: text('currency').notNull(),
  state: text('state').notNull(), lines: jsonb('lines').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
})
export const budgets = pgTable('conversion_proof_budget', {
  checkoutId: text('checkout_id').notNull(), programKey: text('program_key').notNull(),
  amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
}, table => [primaryKey({ columns: [table.checkoutId, table.programKey] })])
export const paymentReceipts = pgTable('conversion_proof_payment', {
  checkoutId: text('checkout_id').primaryKey(), ref: text('ref').notNull(), currency: text('currency').notNull(),
  paidMinor: bigint('paid_minor', { mode: 'bigint' }).notNull(), at: timestamp('at', { withTimezone: true, precision: 3 }).notNull(),
})
export const confirmations = pgTable('conversion_proof_confirmation', {
  checkoutId: text('checkout_id').primaryKey(), ref: text('ref').notNull(), at: timestamp('at', { withTimezone: true, precision: 3 }).notNull(),
})
export const refunds = pgTable('conversion_proof_refund', {
  ref: text('ref').primaryKey(), checkoutId: text('checkout_id').notNull(), lineId: text('line_id').notNull(),
  amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
})
export const cards = pgTable('conversion_proof_card', { userId: uuid('user_id').notNull(), fingerprint: text('fingerprint').notNull() })
export const schema = { ...programConversionsSchema, users, purchases, budgets, paymentReceipts, confirmations, refunds, cards }
export function rows(result) { return Array.isArray(result) ? result : result.rows }

export async function prepare(db) {
  const statements = [
    sql`CREATE TABLE affiliate_enrollments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid UNIQUE NOT NULL,
      status text NOT NULL, commission_pct integer, enrolled_at timestamptz NOT NULL DEFAULT now(), suspended_at timestamptz,
      suspended_reason text, stripe_account_id text UNIQUE, stripe_status text NOT NULL DEFAULT 'none', stripe_payouts_enabled boolean NOT NULL DEFAULT false,
      stripe_updated_at timestamptz, tos_accepted_at timestamptz NOT NULL, tos_version text NOT NULL)`,
    sql`CREATE TABLE referral_links (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_user_id uuid NOT NULL,
      code text NOT NULL UNIQUE, kind text NOT NULL DEFAULT 'referral', commission_pct_override integer, commission_window_days_override integer,
      active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now())`,
    sql`CREATE TABLE referrals (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), referrer_user_id uuid NOT NULL,
      referee_user_id uuid NOT NULL UNIQUE, link_id uuid NOT NULL, kind text NOT NULL DEFAULT 'referral', status text NOT NULL DEFAULT 'pending',
      qualified_at timestamptz, clicked_at timestamptz, commission_pct integer, commission_window_ends_at timestamptz,
      commission_orders_remaining integer, referee_promo_code_id uuid, quarantined_at timestamptz,
      ip_hash_referee text, visitor_id_referrer text, visitor_id_referee text, created_at timestamptz NOT NULL DEFAULT now())`,
    sql`CREATE TABLE conversion_proof_user (id uuid PRIMARY KEY, phone_index text, email_index text, visitor_ref text, created_at timestamptz(3) NOT NULL)`,
    sql`CREATE TABLE conversion_proof_purchase (id text PRIMARY KEY, buyer_user_id uuid NOT NULL REFERENCES conversion_proof_user(id),
      currency text NOT NULL, state text NOT NULL, lines jsonb NOT NULL, created_at timestamptz(3) NOT NULL)`,
    sql`CREATE TABLE conversion_proof_budget (checkout_id text NOT NULL REFERENCES conversion_proof_purchase(id), program_key text NOT NULL,
      amount_minor bigint NOT NULL CHECK(amount_minor >= 0), PRIMARY KEY(checkout_id,program_key))`,
    sql`CREATE TABLE conversion_proof_payment (checkout_id text PRIMARY KEY REFERENCES conversion_proof_purchase(id),
      ref text NOT NULL UNIQUE, currency text NOT NULL, paid_minor bigint NOT NULL CHECK(paid_minor >= 0), at timestamptz(3) NOT NULL)`,
    sql`CREATE TABLE conversion_proof_confirmation (checkout_id text PRIMARY KEY REFERENCES conversion_proof_purchase(id),
      ref text NOT NULL UNIQUE, at timestamptz(3) NOT NULL)`,
    sql`CREATE TABLE conversion_proof_refund (ref text PRIMARY KEY, checkout_id text NOT NULL REFERENCES conversion_proof_payment(checkout_id),
      line_id text NOT NULL, amount_minor bigint NOT NULL CHECK(amount_minor > 0))`,
    sql`CREATE TABLE conversion_proof_card (user_id uuid NOT NULL REFERENCES conversion_proof_user(id), fingerprint text NOT NULL)`,
  ]
  for (const statement of statements) await db.execute(statement)
  await pushProgramsSchema(db)
  await pushAccountsSchema(db)
  await pushProgramConversionsSchema(db)
}

export const reader = {
  async readPurchase(tx, checkoutId, programKey) {
    const [initial] = await tx.select({ buyerUserId: purchases.buyerUserId }).from(purchases).where(eq(purchases.id, checkoutId))
    if (!initial) return null
    const [buyer] = await tx.select().from(users).where(eq(users.id, initial.buyerUserId)).for('update')
    if (!buyer) return null
    const [purchase] = await tx.select().from(purchases).where(and(eq(purchases.id, checkoutId), eq(purchases.buyerUserId, buyer.id))).for('update')
    if (!purchase) return null
    const [budget] = await tx.select().from(budgets).where(and(eq(budgets.checkoutId, checkoutId), eq(budgets.programKey, programKey)))
    if (!budget) return null
    const [payment] = await tx.select().from(paymentReceipts).where(eq(paymentReceipts.checkoutId, checkoutId))
    const [confirmation] = await tx.select().from(confirmations).where(eq(confirmations.checkoutId, checkoutId))
    const paidTotal = purchase.lines.reduce((sum, line) => sum + BigInt(line.netMinor), 0n)
    if (payment) {
      assert.equal(payment.currency, purchase.currency)
      assert.equal(payment.paidMinor, paidTotal)
    }
    const allBudgets = await tx.select().from(budgets).where(eq(budgets.checkoutId, checkoutId))
    assert.ok(allBudgets.reduce((sum, item) => sum + item.amountMinor, 0n) <= paidTotal)
    const refundRows = await tx.select({ lineId: refunds.lineId, total: sql`sum(${refunds.amountMinor})::text` })
      .from(refunds).where(eq(refunds.checkoutId, checkoutId)).groupBy(refunds.lineId)
    const lineRefunds = new Map(refundRows.map(row => [row.lineId, BigInt(row.total)]))
    for (const lineId of lineRefunds.keys()) assert.ok(purchase.lines.some(line => line.lineId === lineId))
    const [prior] = await tx.select({ id: purchases.id }).from(purchases)
      .innerJoin(paymentReceipts, eq(paymentReceipts.checkoutId, purchases.id))
      .where(and(eq(purchases.buyerUserId, buyer.id), ne(purchases.id, checkoutId),
        payment ? or(sql`${paymentReceipts.at} < ${payment.at}`, and(eq(paymentReceipts.at, payment.at), sql`${purchases.id} < ${checkoutId}`)) : undefined)).limit(1)
    const [uncertain] = await tx.select({ id: purchases.id }).from(purchases).where(and(
      eq(purchases.buyerUserId, buyer.id), ne(purchases.id, checkoutId), inArray(purchases.state, ['committed', 'unknown']),
      or(sql`${purchases.createdAt} < ${purchase.createdAt}`, and(eq(purchases.createdAt, purchase.createdAt), sql`${purchases.id} < ${checkoutId}`)),
    )).limit(1)
    return { checkoutId, buyerUserId: buyer.id, currency: purchase.currency, state: purchase.state, createdAt: purchase.createdAt,
      paidAt: payment?.at ?? null, paymentRef: payment?.ref ?? null, confirmedAt: confirmation?.at ?? null, confirmationRef: confirmation?.ref ?? null,
      firstPaidPurchase: prior ? false : uncertain ? null : true, rewardBudgetMinor: budget.amountMinor,
      lines: purchase.lines.map(line => ({ ...line, netMinor: BigInt(line.netMinor), refundedNetMinor: lineRefunds.get(line.lineId) ?? 0n })) }
  },
}

export function fraudHost(tx) {
  return {
    async findExistingUserIdByEmailCanonical(canonical) {
      const [row] = await tx.select({ id: users.id }).from(users).where(eq(users.emailIndex, canonical)).limit(1)
      return row?.id
    },
    async listReferrerCardFingerprints(userId) { return (await tx.select().from(cards).where(eq(cards.userId, userId))).map(row => row.fingerprint) },
    async getUserCardFingerprint(userId) { return (await tx.select().from(cards).where(eq(cards.userId, userId)).limit(1))[0]?.fingerprint },
    async countDistinctReferrersForRefereeCardFingerprint(fingerprint, excludeBuyerId) {
      const result = await tx.execute(sql`SELECT count(DISTINCT c.beneficiary_user_id)::text AS count
        FROM affiliate_program_conversion c JOIN conversion_proof_card p ON p.user_id=c.buyer_user_id
        WHERE p.fingerprint=${fingerprint} AND c.buyer_user_id<>${excludeBuyerId}::uuid`)
      return Number(rows(result)[0].count)
    },
    async getPurchaseCreatedAt(checkoutId) { return (await tx.select({ createdAt: purchases.createdAt }).from(purchases).where(eq(purchases.id, checkoutId)).limit(1))[0]?.createdAt },
    async getUserIdentityRingFields(userId) {
      const [row] = await tx.select({ phoneIndex: users.phoneIndex, emailCanonicalIndex: users.emailIndex }).from(users).where(eq(users.id, userId)).limit(1)
      return row ?? null
    },
    async getUserPhoneIndex(userId) { return (await tx.select({ value: users.phoneIndex }).from(users).where(eq(users.id, userId)).limit(1))[0]?.value },
    async countSignupsByEmailDomainInWindow(domain, hours) {
      return Number(rows(await tx.execute(sql`SELECT count(*)::text AS count FROM conversion_proof_user
        WHERE email_index ILIKE ${'%@' + domain} AND created_at>=now()-interval '1 hour'*${hours}`))[0].count)
    },
    async getLinkConversionStats(referrerUserId, days) {
      const result = rows(await tx.execute(sql`SELECT
        (SELECT count(*) FROM affiliate_program_click cl JOIN referral_links l ON l.id=cl.link_id
          WHERE l.owner_user_id=${referrerUserId}::uuid AND cl.created_at >= current_date-${days}::integer AND cl.created_at<current_date)::text AS clicks,
        (SELECT count(*) FROM affiliate_program_conversion c WHERE c.beneficiary_user_id=${referrerUserId}::uuid
          AND c.paid_at >= current_date-${days}::integer AND c.paid_at<current_date)::text AS conversions`))[0]
      return { clicks: Number(result.clicks), conversions: Number(result.conversions) }
    },
    async getPhoneBlindIndexes(userIds) { return tx.select({ userId: users.id, phoneBlindIndex: users.phoneIndex }).from(users).where(inArray(users.id, userIds)) },
    async getFraudConfig() { return {} },
    async getUserVisitorReference(userId) { return (await tx.select({ value: users.visitorRef }).from(users).where(eq(users.id, userId)).limit(1))[0]?.value ?? null },
  }
}

export async function addUser(db) {
  const id = crypto.randomUUID()
  await db.insert(users).values({ id, phoneIndex: `verified-${id}`, emailIndex: `canonical-${id}`, visitorRef: `visitor-${id}`, createdAt: new Date() })
  return id
}
export async function addPurchase(db, checkoutId, buyerUserId, sellerUserId, programKey = 'partners') {
  await db.insert(purchases).values({ id: checkoutId, buyerUserId, currency: 'USD', state: 'draft', createdAt: new Date(),
    lines: [
      { lineId: `${checkoutId}-a`, vendorId: 'seller-a', vendorOwnerUserId: sellerUserId, productId: 'product-a', netMinor: '1001' },
      { lineId: `${checkoutId}-b`, vendorId: 'seller-b', vendorOwnerUserId: sellerUserId, productId: 'product-b', netMinor: '999' },
    ] })
  await db.insert(budgets).values({ checkoutId, programKey, amountMinor: 500n })
}
export async function setPaid(db, checkoutId, programKey = 'partners') {
  return db.transaction(async tx => {
    const source = await reader.readPurchase(tx, checkoutId, programKey)
    assert.ok(source)
    const at = new Date()
    await tx.insert(paymentReceipts).values({ checkoutId, ref: `settled-${checkoutId}`, currency: source.currency,
      paidMinor: source.lines.reduce((sum, line) => sum + line.netMinor, 0n), at }).onConflictDoNothing()
    await tx.update(purchases).set({ state: 'paid' }).where(and(eq(purchases.id, checkoutId), eq(purchases.buyerUserId, source.buyerUserId)))
  })
}
export async function setConfirmed(db, checkoutId, programKey = 'partners') {
  return db.transaction(async tx => {
    const source = await reader.readPurchase(tx, checkoutId, programKey)
    assert.equal(source?.state, 'paid')
    await tx.insert(confirmations).values({ checkoutId, ref: `buyer-confirmed-${checkoutId}`, at: new Date() }).onConflictDoNothing()
  })
}
export async function recordRefund(db, checkoutId, programKey, ref, amounts) {
  return db.transaction(async tx => {
    const source = await reader.readPurchase(tx, checkoutId, programKey)
    assert.equal(source?.state, 'paid')
    for (const [lineId, amountMinor] of Object.entries(amounts)) {
      const line = source.lines.find(item => item.lineId === lineId)
      assert.ok(line && amountMinor > 0n && amountMinor <= line.netMinor - line.refundedNetMinor)
      await tx.insert(refunds).values({ ref: `${ref}-${lineId}`, checkoutId, lineId, amountMinor })
    }
  })
}
