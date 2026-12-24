import { and, eq, inArray, ne, or, sql } from 'drizzle-orm'
import { bigint, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { createPgliteClient } from '@openprim/db/pglite'
import type { PostgresTransaction } from '@openprim/db'
import { pushAccountsSchema } from '@openprim/ledger/accounts'
import { pushProgramsSchema } from '../programs.js'
import { createPgliteFraudHostStore, hostHarnessTables, usersTable } from '../../../affiliate/src/test/host-store-fixture.js'
import { programConversionsSchema, pushProgramConversionsSchema,
  type ProgramFraudHostStore, type ProgramPurchaseReader, type ProgramPurchaseFacts, type ProgramPurchaseLine } from '../conversions.js'
import type { AdapterConfig } from '@openprim/affiliate/fraud'

export const BENEFICIARY = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
export const BUYER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
export const SECOND_BENEFICIARY = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
export const SELLER = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
export const SECOND_BUYER = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
export const ADMIN = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
export type StoredPurchaseLine = Omit<ProgramPurchaseLine, 'netMinor' | 'refundedNetMinor'> & { netMinor: string; refundedNetMinor: string }
export const conversionSource = pgTable('program_test_purchase', {
  id: text('id').primaryKey(), buyerUserId: uuid('buyer_user_id').notNull(), currency: text('currency').notNull(),
  state: text('state').$type<ProgramPurchaseFacts['state']>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
  paidAt: timestamp('paid_at', { withTimezone: true, precision: 3 }), paymentRef: text('payment_ref'),
  confirmedAt: timestamp('confirmed_at', { withTimezone: true, precision: 3 }), confirmationRef: text('confirmation_ref'),
  rewardBudgetMinor: bigint('reward_budget_minor', { mode: 'bigint' }).notNull(),
  lines: jsonb('lines').$type<StoredPurchaseLine[]>().notNull(),
})
const userVisitor = pgTable('program_test_visitor', { userId: uuid('user_id').primaryKey(), visitorRef: text('visitor_ref') })
export const conversionFixtureSchema = { ...programConversionsSchema, ...hostHarnessTables, conversionSource, userVisitor }
export type ConversionFixtureSchema = typeof conversionFixtureSchema
export type ConversionFixtureDb = ReturnType<typeof createPgliteClient<ConversionFixtureSchema>>

export const purchaseReader: ProgramPurchaseReader<ConversionFixtureSchema> = {
  async readPurchase(tx, checkoutId, _programKey) {
    const [initial] = await tx.select({ buyerId: conversionSource.buyerUserId }).from(conversionSource).where(eq(conversionSource.id, checkoutId)).limit(1)
    if (!initial) return null
    const [user] = await tx.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.id, initial.buyerId)).for('update')
    if (!user) return null
    const [row] = await tx.select().from(conversionSource).where(and(eq(conversionSource.id, checkoutId), eq(conversionSource.buyerUserId, user.id))).for('update')
    if (!row) return null
    const [uncertain] = await tx.select({ id: conversionSource.id }).from(conversionSource).where(and(
      eq(conversionSource.buyerUserId, user.id), ne(conversionSource.id, row.id), inArray(conversionSource.state, ['committed', 'unknown']),
      or(sql`${conversionSource.createdAt} < ${row.createdAt}`, and(eq(conversionSource.createdAt, row.createdAt), sql`${conversionSource.id} < ${row.id}`)),
    )).limit(1)
    const [prior] = await tx.select({ id: conversionSource.id }).from(conversionSource).where(and(
      eq(conversionSource.buyerUserId, user.id), ne(conversionSource.id, row.id), eq(conversionSource.state, 'paid'),
      row.paidAt === null ? sql`true` : or(sql`${conversionSource.paidAt} < ${row.paidAt}`, and(eq(conversionSource.paidAt, row.paidAt), sql`${conversionSource.id} < ${row.id}`)),
    )).limit(1)
    return { checkoutId: row.id, buyerUserId: row.buyerUserId, currency: row.currency, state: row.state,
      createdAt: row.createdAt, paidAt: row.paidAt, paymentRef: row.paymentRef, confirmedAt: row.confirmedAt, confirmationRef: row.confirmationRef,
      firstPaidPurchase: prior ? false : uncertain ? null : true, rewardBudgetMinor: row.rewardBudgetMinor,
      lines: row.lines.map(line => ({ ...line, netMinor: BigInt(line.netMinor), refundedNetMinor: BigInt(line.refundedNetMinor) })) }
  },
}
export function fraudHost(tx: PostgresTransaction<ConversionFixtureSchema>): ProgramFraudHostStore {
  return {
    ...createPgliteFraudHostStore(tx),
    async getFraudConfig() {
      const result: unknown = await tx.execute(sql`SELECT fraud_config FROM referral_settings WHERE id=1`)
      const rows = Array.isArray(result) ? result : (result as { rows?: Array<{ fraud_config: Record<string, AdapterConfig> | null }> }).rows
      return rows?.[0]?.fraud_config ?? null
    },
    async getUserVisitorReference(userId) {
      const [row] = await tx.select().from(userVisitor).where(eq(userVisitor.userId, userId)).limit(1)
      return row?.visitorRef ?? null
    },
    async getPurchaseCreatedAt(checkoutId) {
      const [row] = await tx.select({ createdAt: conversionSource.createdAt }).from(conversionSource).where(eq(conversionSource.id, checkoutId)).limit(1)
      return row?.createdAt ?? null
    },
  }
}
export function screening(): Record<string, AdapterConfig> {
  return {
    'email-canonical': { enabled: false }, 'email-disposable': { enabled: false },
    'phone-linetype': { enabled: false }, 'email-catchall-domain': { enabled: false },
    'bot-signup': { enabled: false }, 'ip-reputation': { enabled: false },
    'ip-cluster': { enabled: true }, 'velocity-conversion': { enabled: true },
    'phone-required-earn': { enabled: true }, 'identity-ring': { enabled: true },
    'payment-instrument': { enabled: true }, 'device-fingerprint': { enabled: true },
  }
}
export async function setScreening(db: ConversionFixtureDb, config: Record<string, AdapterConfig> | null): Promise<void> {
  await db.execute(sql`UPDATE referral_settings SET fraud_config=${JSON.stringify(config)}::jsonb WHERE id=1`)
}
export async function prepareConversionFixture<S extends ConversionFixtureSchema>(
  db: ReturnType<typeof createPgliteClient<S>>,
): Promise<void> {
  const statements = [
    sql`CREATE TABLE users (id uuid PRIMARY KEY, email text, email_index text, phone_index text,
      email_canonical_index text, created_at timestamptz NOT NULL DEFAULT now())`,
    sql`CREATE TABLE affiliate_enrollments (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL UNIQUE, status text NOT NULL,
      commission_pct integer, enrolled_at timestamptz NOT NULL DEFAULT now(), suspended_at timestamptz, suspended_reason text,
      stripe_account_id text UNIQUE, stripe_status text NOT NULL DEFAULT 'none', stripe_payouts_enabled boolean NOT NULL DEFAULT false,
      stripe_updated_at timestamptz, tos_accepted_at timestamptz NOT NULL, tos_version text NOT NULL)`,
    sql`CREATE TABLE referral_links (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), owner_user_id uuid NOT NULL, code text NOT NULL UNIQUE,
      kind text NOT NULL DEFAULT 'referral', commission_pct_override integer, commission_window_days_override integer,
      active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now())`,
    sql`CREATE TABLE referrals (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), referrer_user_id uuid NOT NULL,
      referee_user_id uuid NOT NULL UNIQUE, link_id uuid NOT NULL, kind text NOT NULL DEFAULT 'referral', status text NOT NULL DEFAULT 'pending',
      qualified_at timestamptz, clicked_at timestamptz, commission_pct integer, commission_window_ends_at timestamptz,
      commission_orders_remaining integer, referee_promo_code_id uuid, quarantined_at timestamptz,
      ip_hash_referee text, visitor_id_referrer text, visitor_id_referee text,
      created_at timestamptz NOT NULL DEFAULT now())`,
    sql`CREATE TABLE payment_methods (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, card_fingerprint text)`,
    sql`CREATE TABLE purchases (id uuid PRIMARY KEY, user_id uuid, deal_id uuid, created_at timestamptz)`,
    sql`CREATE TABLE referral_settings (id integer PRIMARY KEY, fraud_config jsonb)`,
    sql`CREATE TABLE referral_link_stats_daily (link_id uuid NOT NULL, day date NOT NULL, clicks integer NOT NULL, signups integer NOT NULL)`,
    sql`CREATE TABLE program_test_visitor (user_id uuid PRIMARY KEY, visitor_ref text)`,
    sql`CREATE TABLE program_test_purchase (id text PRIMARY KEY, buyer_user_id uuid NOT NULL, currency text NOT NULL,
      state text NOT NULL, created_at timestamptz(3) NOT NULL, paid_at timestamptz(3), payment_ref text,
      confirmed_at timestamptz(3), confirmation_ref text, reward_budget_minor bigint NOT NULL, lines jsonb NOT NULL)`,
  ]
  for (const statement of statements) await db.execute(statement)
  await pushProgramsSchema(db)
  await pushAccountsSchema(db)
  await pushProgramConversionsSchema(db)
}
export async function makeConversionFixture(): Promise<ConversionFixtureDb> {
  const db = createPgliteClient({ schema: conversionFixtureSchema })
  await prepareConversionFixture(db)
  return db
}
export async function resetConversionFixture(db: ConversionFixtureDb): Promise<void> {
  await db.execute(sql`TRUNCATE affiliate_program_conversion_line, affiliate_program_conversion, affiliate_program_buyer_usage,
    affiliate_program_click, affiliate_program_terms, affiliate_enrollments, referral_links, referrals, payment_methods,
    purchases, referral_settings, referral_link_stats_daily, program_test_visitor, program_test_purchase, users,
    ledger_entries, wallet_balances, wallet_vesting, ledger_entry_vesting, ledger_account CASCADE`)
  for (const id of [BENEFICIARY, BUYER, SECOND_BENEFICIARY, SELLER, SECOND_BUYER, ADMIN]) {
    await db.insert(usersTable).values({ id, phoneIndex: `verified-${id}`, emailCanonicalIndex: `email-${id}` })
    await db.insert(userVisitor).values({ userId: id, visitorRef: `device-${id}` })
  }
  await db.execute(sql`INSERT INTO referral_settings(id,fraud_config) VALUES (1,${JSON.stringify(screening())}::jsonb)`)
}
export async function source(db: ConversionFixtureDb, checkoutId = 'purchase-one', buyerUserId = BUYER, lines?: StoredPurchaseLine[]): Promise<void> {
  await db.insert(conversionSource).values({ id: checkoutId, buyerUserId, currency: 'USD', state: 'draft', createdAt: new Date(),
    rewardBudgetMinor: 500n, lines: lines ?? [
      { lineId: 'line-a', vendorId: 'vendor-a', vendorOwnerUserId: SELLER, productId: 'product-a', netMinor: '1001', refundedNetMinor: '0' },
      { lineId: 'line-b', vendorId: 'vendor-b', vendorOwnerUserId: SELLER, productId: 'product-b', netMinor: '999', refundedNetMinor: '0' },
    ] })
}
export async function paid(db: ConversionFixtureDb, checkoutId = 'purchase-one', at = new Date()): Promise<void> {
  await db.update(conversionSource).set({ state: 'paid', paidAt: at, paymentRef: `verified-payment-${checkoutId}` }).where(eq(conversionSource.id, checkoutId))
}
export async function refunds(db: ConversionFixtureDb, checkoutId: string, amounts: Record<string, string>): Promise<void> {
  const [row] = await db.select().from(conversionSource).where(eq(conversionSource.id, checkoutId))
  if (!row) throw new Error('Fixture source missing')
  await db.update(conversionSource).set({ lines: row.lines.map(line => ({ ...line, refundedNetMinor: amounts[line.lineId] ?? line.refundedNetMinor })) }).where(eq(conversionSource.id, checkoutId))
}
