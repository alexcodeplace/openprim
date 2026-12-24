import assert from 'node:assert/strict'
import { eq, sql } from 'drizzle-orm'
import { integer, pgTable, text, uuid } from 'drizzle-orm/pg-core'
import { pushSchema as pushPromotionsSchema } from '@openprim/commerce-promotions'
import { createProgramLink, recordProgramClick } from '@openprim/commerce-marketplace/programs'
import { welcomeDbSchema, pushWelcomeSchema } from '@openprim/commerce-marketplace/welcome'
import { schema as conversionSchema, prepare, users, fraudHost, addUser, rows } from './conversion-proof-source.mjs'

export const signup = pgTable('welcome_proof_signup', {
  userId: uuid('user_id').primaryKey(), eventId: text('event_id').notNull(), receiptId: uuid('receipt_id'),
  visitorRef: text('visitor_ref'), email: text('email').notNull(), phone: text('phone'), botScore: integer('bot_score'),
})
export const schema = { ...conversionSchema, ...welcomeDbSchema, signup }
export async function prepareWelcome(db) {
  await prepare(db)
  await db.execute(sql`ALTER TABLE referrals ADD CONSTRAINT welcome_fixture_real_referral_state CHECK (status IN ('pending','qualified','rejected','quarantined'))`)
  await db.execute(sql`CREATE TABLE fraud_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES conversion_proof_user(id),
    referral_id uuid REFERENCES referrals(id), decision_point text NOT NULL, adapter text NOT NULL, action text NOT NULL,
    codes text[] NOT NULL DEFAULT '{}', detail jsonb, resolved_by uuid, resolved_at timestamptz, ts timestamptz NOT NULL DEFAULT now()
  )`)
  await db.execute(sql`CREATE UNIQUE INDEX welcome_fixture_fraud_noref ON fraud_events(user_id,decision_point,adapter) WHERE referral_id IS NULL AND resolved_at IS NULL`)
  await db.execute(sql`CREATE UNIQUE INDEX welcome_fixture_fraud_ref ON fraud_events(user_id,referral_id,decision_point,adapter) WHERE referral_id IS NOT NULL AND resolved_at IS NULL`)
  await db.execute(sql`CREATE TABLE welcome_proof_signup (
    user_id uuid PRIMARY KEY REFERENCES conversion_proof_user(id), event_id text NOT NULL UNIQUE, receipt_id uuid,
    visitor_ref text, email text NOT NULL, phone text, bot_score integer
  )`)
  await db.execute(sql`CREATE TABLE welcome_proof_settings (id integer PRIMARY KEY, unavailable boolean NOT NULL, config jsonb NOT NULL)`)
  await db.execute(sql`INSERT INTO welcome_proof_settings VALUES (1,false,'{}')`)
  await pushPromotionsSchema(db)
  await pushWelcomeSchema(db)
}
export const signupReader = {
  async readSignup(tx, userId) {
    const [user] = await tx.select().from(users).where(eq(users.id, userId)).for('update')
    if (!user) return null
    const [event] = await tx.select().from(signup).where(eq(signup.userId, userId)).for('update')
    if (!event) return null
    return { userId: user.id, signupEventId: event.eventId, createdAt: user.createdAt,
      receiptId: event.receiptId, visitorRef: event.visitorRef, email: event.email, phone: event.phone, cfBotScore: event.botScore }
  },
}
export function signupHost(tx) {
  const original = fraudHost(tx)
  return { ...original,
    async getFraudConfig() { return rows(await tx.execute(sql`SELECT config FROM welcome_proof_settings WHERE id=1`))[0]?.config ?? null },
    async findExistingUserIdByEmailCanonical(canonical) {
      const settings = rows(await tx.execute(sql`SELECT unavailable FROM welcome_proof_settings WHERE id=1`))[0]
      if (settings?.unavailable) throw new Error('private-native-welcome-source')
      return original.findExistingUserIdByEmailCanonical(canonical)
    },
  }
}
export const deps = { source: signupReader, fraudHost: signupHost }
export function policy(patch = {}) {
  return { programKey: 'friends', version: 'welcome-native-v1', currency: 'USD', amountMinor: 400n,
    validForSeconds: 86400, signupWindowSeconds: 3600, attributionModel: 'last-click',
    reward: { programKey: 'friends', version: 'referral-native-v1', kind: 'referral', currency: 'USD',
      attributionModel: 'last-click', firstPurchaseOnly: true, maxOrdersPerBuyer: 1, earningWindowSeconds: 604800,
      accountPurpose: 'referral-credit', accountKind: 'credit', maturityAnchor: 'paid', holdSeconds: 0,
      withdrawalAnchor: 'never', withdrawalDelaySeconds: 0 }, ...patch }
}
export async function register(db, referrer, programKey = 'friends') {
  const visitorRef = `protected_signup_${crypto.randomUUID()}`
  const link = await db.transaction(tx => createProgramLink(tx, { userId: referrer, capabilities: [] }, {
    operationId: crypto.randomUUID(), programKey, kind: 'referral', targetPath: '/welcome',
  }))
  const click = await db.transaction(tx => recordProgramClick(tx, { code: link.code, operationId: crypto.randomUUID(), visitorRef,
    windowSeconds: 86400, security: { ipHash: '0123456789abcdef', refererUrl: 'https://publisher.example/article', country: 'US',
      userAgent: 'NativeWelcomeBrowser', secFetch: { secFetchMode: 'navigate', secFetchDest: 'document', secFetchSite: 'cross-site' },
      settings: { allowedCountries: ['US'], brandKeywordBlocklist: [], disallowedRefererHosts: [], couponDomains: [] } },
  }))
  assert.equal(click.accepted, true, JSON.stringify(click))
  const userId = await addUser(db)
  await db.insert(signup).values({ userId, eventId: `signup-${userId}`, receiptId: click.receiptId, visitorRef,
    email: `${userId}@example.com`, phone: null, botScore: 99 })
  return { userId, link, receiptId: click.receiptId, visitorRef }
}
