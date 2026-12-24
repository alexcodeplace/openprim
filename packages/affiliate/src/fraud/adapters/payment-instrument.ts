import { countDistinct, inArray } from 'drizzle-orm'
import type { FraudAdapter, EarnCtx, FraudSignal, AdapterConfig } from '../types.js'
import { referralsTable } from '../../schema.js'

/** How many people sent you at least one of these users. */
async function countReferrers(ctx: EarnCtx, userIds: string[]): Promise<number> {
  if (userIds.length === 0) return 0
  if (ctx.programConversionId !== undefined) return ctx.countReferrersOf(userIds)
  const [found] = await ctx.db.select({ referrers: countDistinct(referralsTable.referrerUserId) }).from(referralsTable)
    .where(inArray(referralsTable.refereeUserId, userIds))
  return found?.referrers ?? 0
}

export const paymentInstrumentAdapter: FraudAdapter<EarnCtx> = {
  key: 'payment-instrument',
  points: ['EARN'],
  needs: ['userIdsWithCard'],
  async evaluate(ctx: EarnCtx, _cfg: AdapterConfig): Promise<FraudSignal | null> {
    const { referrer, referee } = ctx
    const shared = referee.cardFingerprints.find((card) => referrer.cardFingerprints.includes(card))
    if (shared) {
      return {
        adapter: 'payment-instrument',
        action: 'block',
        codes: ['SHARED_CARD_FINGERPRINT'],
        detail: { fingerprintSuffix: shared.slice(-8) },
      }
    }

    // The same card on other accounts that somebody referred: one person who signs up again and again.
    for (const card of referee.cardFingerprints) {
      const others = (await ctx.host.userIdsWithCard!(card)).filter((id) => id !== referee.id)
      const otherReferrals = await countReferrers(ctx, others)
      if (otherReferrals > 0) {
        return {
          adapter: 'payment-instrument',
          action: 'flag',
          codes: ['CARD_SEEN_IN_OTHER_REFERRAL'],
          detail: { fingerprintSuffix: card.slice(-8), otherReferrals },
        }
      }
    }

    return null
  },
}
