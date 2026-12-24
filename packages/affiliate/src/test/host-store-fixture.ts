/**
 * Test-only FraudHostStore over the PGLite oracle + pgTable stubs for harness drizzle schema.
 * Never exported from any package entrypoint; never imported by src/fraud/** runtime code.
 */
import { queryRows, type QueryRows } from './query-rows.js'
import { date, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'
import { eq, inArray, sql } from 'drizzle-orm'
import type { FraudDb } from '../fraud/types.js'
import type { FraudHostStore } from '../fraud/host-store.js'

/** PGLite harness drizzle stubs — mirror host-owned tables, test-only. */
export const usersTable = pgTable('users', {
  id: uuid('id').primaryKey(),
  email: text('email'),
  emailIndex: text('email_index'),
  phoneIndex: text('phone_index'),
  emailCanonicalIndex: text('email_canonical_index'),
  createdAt: timestamp('created_at', { withTimezone: true }),
})

export const paymentMethodsTable = pgTable('payment_methods', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id').notNull(),
  cardFingerprint: text('card_fingerprint'),
})

export const purchasesTable = pgTable('purchases', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id'),
  dealId: uuid('deal_id'),
  createdAt: timestamp('created_at', { withTimezone: true }),
})

/** Host-resident analytics rollup — test-only stub, never in affiliate schema. */
export const referralLinkStatsDailyTable = pgTable('referral_link_stats_daily', {
  linkId: uuid('link_id').notNull(),
  day: date('day').notNull(),
  clicks: integer('clicks').notNull().default(0),
  signups: integer('signups').notNull().default(0),
})

export const hostHarnessTables = {
  usersTable,
  paymentMethodsTable,
  purchasesTable,
  referralLinkStatsDailyTable,
}

export function createPgliteFraudHostStore(db: FraudDb): Required<FraudHostStore> {
  return {
    async users(ids) {
      const found = await db
        .select({ id: usersTable.id, phoneIndex: usersTable.phoneIndex, emailIndex: usersTable.emailCanonicalIndex })
        .from(usersTable)
        .where(inArray(usersTable.id, ids))
      const cards = await db
        .select({ userId: paymentMethodsTable.userId, fingerprint: paymentMethodsTable.cardFingerprint })
        .from(paymentMethodsTable)
        .where(inArray(paymentMethodsTable.userId, ids))
      return found.map((user) => ({
        ...user,
        cardFingerprints: cards.flatMap((card) => card.userId === user.id && card.fingerprint ? [card.fingerprint] : []),
      }))
    },

    async userIdsWithEmail(email) {
      const rows = await db.select({ id: usersTable.id }).from(usersTable).where(eq(usersTable.emailCanonicalIndex, email))
      return rows.map((row) => row.id)
    },

    async userIdsWithCard(fingerprint) {
      const rows = await db
        .select({ userId: paymentMethodsTable.userId })
        .from(paymentMethodsTable)
        .where(eq(paymentMethodsTable.cardFingerprint, fingerprint))
      return rows.map((row) => row.userId)
    },

    async purchasedAt(purchaseId) {
      const rows = await db
        .select({ createdAt: purchasesTable.createdAt })
        .from(purchasesTable)
        .where(eq(purchasesTable.id, purchaseId))
        .limit(1)
      return rows[0]?.createdAt ?? null
    },

    async signupsByDomain(domain, windowHours) {
      const result = (await db.execute(sql`
        SELECT COUNT(*) AS cnt
        FROM users
        WHERE email_canonical_index ILIKE ${'%@' + domain}
          AND created_at >= NOW() - (INTERVAL '1 hour' * ${windowHours})
      `)) as QueryRows<{ cnt: string }>
      return Number(queryRows(result)[0]?.cnt ?? 0)
    },

    async linkStats(referrerUserId, windowDays) {
      const result = (await db.execute(sql`
        SELECT
          COALESCE(SUM(ls.clicks), 0)  AS clicks,
          COALESCE(SUM(ls.signups), 0) AS conversions
        FROM referral_links rl
        JOIN referral_link_stats_daily ls ON ls.link_id = rl.id
        WHERE rl.owner_user_id = ${referrerUserId}
          AND ls.day BETWEEN (CURRENT_DATE - ${windowDays}::int) AND (CURRENT_DATE - 1)
      `)) as QueryRows<{ conversions: string; clicks: string }>
      const row = queryRows(result)[0]
      return {
        clicks: Number(row?.clicks ?? 0),
        conversions: Number(row?.conversions ?? 0),
      }
    },
  }
}
