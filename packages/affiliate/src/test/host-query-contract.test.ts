import { afterEach, describe, expect, it } from 'vitest'
import { sql } from 'drizzle-orm'
import { makeTestDb, closeTestDb } from './pglite-db.js'
import { createPgliteMaturityHostStore } from './maturity-host-store-fixture.js'
import { createPgliteFraudHostStore } from './host-store-fixture.js'

afterEach(closeTestDb)

describe('test host adapters preserve active-transaction query results', () => {
  it('returns identical settings and real redemption facts inside and outside a transaction', async () => {
    const db = await makeTestDb()
    const dealId = crypto.randomUUID(), sourceId = crypto.randomUUID()
    await db.execute(sql`UPDATE referral_settings SET hold_days=7, dispute_window_days=35 WHERE id=1`)
    await db.execute(sql`INSERT INTO deals(id,deal_type,window_end) VALUES (${dealId}::uuid,'COUPON','2030-01-02T00:00:00Z')`)
    await db.execute(sql`INSERT INTO purchases(id,deal_id,created_at,redeemed_at) VALUES (${sourceId}::uuid,${dealId}::uuid,'2020-01-01T00:00:00Z','2020-01-02T00:00:00Z')`)
    const refs = [{ sourceType: 'purchase', sourceId }]
    const outside = createPgliteMaturityHostStore(db)
    expect(await outside.getReferralSettings()).toEqual({ holdDays: 7, disputeWindowDays: 35 })
    const facts = await outside.getRedemptionFacts(refs)
    expect(facts).toMatchObject([{ sourceType: 'purchase', sourceId, kind: 'coupon', redeemedAt: new Date('2020-01-02T00:00:00Z') }])
    await db.transaction(async tx => {
      const inside = createPgliteMaturityHostStore(tx)
      expect(await inside.getReferralSettings()).toEqual({ holdDays: 7, disputeWindowDays: 35 })
      expect(await inside.getRedemptionFacts(refs)).toEqual(facts)
    })
  })

  it('returns identical fraud answers through the transaction facade', async () => {
    const db = await makeTestDb()
    const outside = createPgliteFraudHostStore(db)
    const referrerId = crypto.randomUUID(), userId = crypto.randomUUID()
    await db.execute(sql`INSERT INTO users(id,email,phone_index,email_canonical_index) VALUES (${userId}::uuid,'one@example.test','phone-one','one@example.test')`)
    await db.execute(sql`INSERT INTO payment_methods(id,user_id,card_fingerprint) VALUES (${crypto.randomUUID()}::uuid,${userId}::uuid,'card-one')`)
    const observed = {
      users: await outside.users([userId, referrerId]),
      cards: await outside.userIdsWithCard('card-one'),
      emails: await outside.userIdsWithEmail('one@example.test'),
      stats: await outside.linkStats(referrerId, 30),
    }
    expect(observed).toEqual({ users: [{ id: userId, phoneIndex: 'phone-one', emailIndex: 'one@example.test', cardFingerprints: ['card-one'] }],
      cards: [userId], emails: [userId], stats: { clicks: 0, conversions: 0 } })
    await db.transaction(async tx => {
      const inside = createPgliteFraudHostStore(tx)
      expect(await inside.users([userId, referrerId])).toEqual(observed.users)
      expect(await inside.userIdsWithCard('card-one')).toEqual(observed.cards)
      expect(await inside.userIdsWithEmail('one@example.test')).toEqual(observed.emails)
      expect(await inside.linkStats(referrerId, 30)).toEqual(observed.stats)
    })
  })
})
