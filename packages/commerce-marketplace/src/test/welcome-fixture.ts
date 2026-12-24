import { eq, sql } from 'drizzle-orm'
import { integer, pgTable, text, uuid } from 'drizzle-orm/pg-core'
import { createPgliteClient } from '@openprim/db/pglite'
import type { PostgresTransaction } from '@openprim/db'
import type { AdapterConfig, FraudHostStore } from '@openprim/affiliate/fraud'
import { pushSchema as pushPromotionsSchema } from '@openprim/commerce-promotions'
import { createProgramLink, recordProgramClick } from '../programs.js'
import { welcomeDbSchema, pushWelcomeSchema, type WelcomeSignupReader, type ReferralWelcomePolicy } from '../welcome.js'
import { createPgliteFraudHostStore, usersTable } from '../../../affiliate/src/test/host-store-fixture.js'
import { BENEFICIARY, conversionFixtureSchema, prepareConversionFixture, resetConversionFixture } from './conversion-fixture.js'

export const signupProof = pgTable('welcome_test_signup', {
  userId: uuid('user_id').primaryKey(), eventId: text('event_id').notNull(), receiptId: uuid('receipt_id'),
  visitorRef: text('visitor_ref'), phone: text('phone'), botScore: integer('bot_score'),
})
export const welcomeFixtureSchema = { ...conversionFixtureSchema, ...welcomeDbSchema, signupProof }
export type WelcomeFixtureSchema = typeof welcomeFixtureSchema
export type WelcomeFixtureDb = ReturnType<typeof createPgliteClient<WelcomeFixtureSchema>>

export const signupReader: WelcomeSignupReader<WelcomeFixtureSchema> = {
  async readSignup(tx, userId) {
    const [user] = await tx.select().from(usersTable).where(eq(usersTable.id, userId)).for('update')
    if (!user) return null
    const [event] = await tx.select().from(signupProof).where(eq(signupProof.userId, user.id)).for('update')
    if (!event || !user.email || !user.createdAt) return null
    return { userId: user.id, signupEventId: event.eventId, createdAt: user.createdAt,
      receiptId: event.receiptId, visitorRef: event.visitorRef, email: user.email, phone: event.phone, cfBotScore: event.botScore }
  },
}
export function signupFraudHost(tx: PostgresTransaction<WelcomeFixtureSchema>, unavailable = false): FraudHostStore {
  const base = createPgliteFraudHostStore(tx)
  return { ...base,
    async getFraudConfig() {
      const result: unknown = await tx.execute(sql`SELECT fraud_config FROM referral_settings WHERE id=1`)
      const rows = Array.isArray(result) ? result : (result as { rows?: { fraud_config?: Record<string, AdapterConfig> | null }[] }).rows
      return rows?.[0]?.fraud_config ?? null
    },
    async findExistingUserIdByEmailCanonical(canonical: string) {
      if (unavailable) throw new Error('private-welcome-directory-token')
      return base.findExistingUserIdByEmailCanonical(canonical)
    },
  }
}
export function welcomePolicy(): ReferralWelcomePolicy {
  return { programKey: 'friends', version: 'welcome-v1', currency: 'USD', amountMinor: 400n,
    validForSeconds: 86400, signupWindowSeconds: 3600, attributionModel: 'last-click',
    reward: { programKey: 'friends', version: 'referral-v1', kind: 'referral', currency: 'USD',
      attributionModel: 'last-click', firstPurchaseOnly: true, maxOrdersPerBuyer: 1, earningWindowSeconds: 604800,
      accountPurpose: 'referral-credit', accountKind: 'credit', maturityAnchor: 'paid', holdSeconds: 0,
      withdrawalAnchor: 'never', withdrawalDelaySeconds: 0 } }
}
export async function makeWelcomeFixture(): Promise<WelcomeFixtureDb> {
  const db = createPgliteClient({ schema: welcomeFixtureSchema })
  await prepareConversionFixture(db)
  await db.execute(sql`CREATE TABLE fraud_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, referral_id uuid REFERENCES referrals(id),
    decision_point text NOT NULL, adapter text NOT NULL, action text NOT NULL, codes text[] NOT NULL DEFAULT '{}',
    detail jsonb, resolved_by uuid, resolved_at timestamptz, ts timestamptz NOT NULL DEFAULT now()
  )`)
  await db.execute(sql`CREATE UNIQUE INDEX fraud_events_open_noref_uq ON fraud_events(user_id,decision_point,adapter) WHERE referral_id IS NULL AND resolved_at IS NULL`)
  await db.execute(sql`CREATE UNIQUE INDEX fraud_events_open_uq ON fraud_events(user_id,referral_id,decision_point,adapter) WHERE referral_id IS NOT NULL AND resolved_at IS NULL`)
  await db.execute(sql`CREATE TABLE welcome_test_signup (
    user_id uuid PRIMARY KEY, event_id text UNIQUE NOT NULL, receipt_id uuid, visitor_ref text, phone text, bot_score integer
  )`)
  await pushPromotionsSchema(db)
  await pushWelcomeSchema(db)
  return db
}
export async function resetWelcomeFixture(db: WelcomeFixtureDb): Promise<void> {
  await db.execute(sql`TRUNCATE affiliate_welcome_review, affiliate_welcome_grant, fraud_events, welcome_test_signup,
    promo_reservation_line, promo_reservation, promo_recipient, promo_user_usage, promo CASCADE`)
  await resetConversionFixture(db)
  await db.execute(sql`UPDATE referral_settings SET fraud_config='{}'::jsonb WHERE id=1`)
}
export async function touch(db: WelcomeFixtureDb, ownerUserId = BENEFICIARY, programKey = 'friends') {
  const visitorRef = `welcome_visitor_${crypto.randomUUID()}`
  const link = await db.transaction(tx => createProgramLink(tx, { userId: ownerUserId, capabilities: [] }, {
    operationId: crypto.randomUUID(), programKey, kind: 'referral', targetPath: '/welcome',
  }))
  const click = await db.transaction(tx => recordProgramClick(tx, { code: link.code, visitorRef, operationId: crypto.randomUUID(), windowSeconds: 86400,
    security: { ipHash: '0123456789abcdef', refererUrl: 'https://publisher.example/article', userAgent: 'FixtureBrowser', country: 'US',
      secFetch: { secFetchMode: 'navigate', secFetchDest: 'document', secFetchSite: 'cross-site' },
      settings: { allowedCountries: ['US'], brandKeywordBlocklist: [], disallowedRefererHosts: [], couponDomains: [] } } }))
  if (!click.accepted) throw new Error('Expected valid fixture click')
  return { link, receiptId: click.receiptId, visitorRef }
}
export async function registration(db: WelcomeFixtureDb, evidence: { receiptId: string | null; visitorRef: string | null }) {
  const userId = crypto.randomUUID(), createdAt = new Date(), signupEventId = `registered-${userId}`
  await db.insert(usersTable).values({ id: userId, email: `${userId}@example.com`, createdAt,
    phoneIndex: `verified-${userId}`, emailCanonicalIndex: `canonical-${userId}` })
  await db.insert(signupProof).values({ userId, eventId: signupEventId, receiptId: evidence.receiptId, visitorRef: evidence.visitorRef, phone: null, botScore: 99 })
  return { userId, createdAt, signupEventId }
}
export async function newSignup(db: WelcomeFixtureDb, ownerUserId = BENEFICIARY, programKey = 'friends') {
  const evidence = await touch(db, ownerUserId, programKey)
  return { ...evidence, ...await registration(db, evidence) }
}
