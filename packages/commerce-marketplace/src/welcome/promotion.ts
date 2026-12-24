import { and, eq, inArray, isNull } from 'drizzle-orm'
import type { PostgresTransaction } from '@openprim/db'
import { createPromotion, sealPromotionPolicy } from '@openprim/commerce-promotions'
import { bytesToHex } from '../bytes-to-hex.js'
import { referralsTable } from '@openprim/affiliate/schema'
import { ReferralWelcomeError } from './errors.js'
import type { WelcomeDbSchema } from './schema.js'
import type { GrantOutcome, GrantRow } from './rows.js'

type GiftSource = Pick<GrantRow, 'id' | 'userId' | 'beneficiaryUserId' | 'linkId' | 'referralId' | 'amountMinor' | 'currency' | 'signupAt' | 'expiresAt'>
/** One module-owned operation identity; promotion owns its own creation/idempotency mechanism. */
function promotionOperation(grantId: string): string { return `welcome-${grantId}` }
export async function issueGift<S extends WelcomeDbSchema>(tx: PostgresTransaction<S>, grant: GiftSource, now: Date): Promise<GrantOutcome> {
  if (grant.referralId === null || grant.linkId === null || grant.beneficiaryUserId === null) throw new ReferralWelcomeError('WELCOME_INTEGRITY')
  if (grant.expiresAt <= now) return { bindingState: 'accepted', incentiveState: 'expired', reason: 'INCENTIVE_EXPIRED',
    referralId: grant.referralId, promotionId: null, promotionCode: null, promotionSealedAt: null }
  const code = `WELCOME_${bytesToHex(crypto.getRandomValues(new Uint8Array(18))).toUpperCase()}`
  const campaign = await createPromotion(tx, { vendorId: null }, {
    operationId: promotionOperation(grant.id), recipientUserIds: [grant.userId],
    definition: { code, kind: 'fixed', valueAmount: grant.amountMinor, currency: grant.currency, scope: { kind: 'all' },
      eligibility: { firstPurchaseOnly: true, allowlistOnly: true }, maxUses: 1, perUserCap: 1, active: true,
      startsAt: grant.signupAt, endsAt: grant.expiresAt },
  })
  const sealed = await sealPromotionPolicy(tx, { vendorId: null, promoId: campaign.promotion.id })
  if (sealed.sealedAt === null) throw new ReferralWelcomeError('WELCOME_INTEGRITY')
  const [attached] = await tx.update(referralsTable).set({ refereePromoCodeId: sealed.promotion.id }).where(and(
    eq(referralsTable.id, grant.referralId), eq(referralsTable.refereeUserId, grant.userId),
    eq(referralsTable.referrerUserId, grant.beneficiaryUserId), eq(referralsTable.linkId, grant.linkId), eq(referralsTable.kind, 'referral'),
    inArray(referralsTable.status, ['pending', 'qualified']), isNull(referralsTable.quarantinedAt), isNull(referralsTable.refereePromoCodeId),
  )).returning({ id: referralsTable.id })
  if (!attached) throw new ReferralWelcomeError('WELCOME_INTEGRITY')
  return { bindingState: 'accepted', incentiveState: 'issued', reason: null, referralId: grant.referralId,
    promotionId: sealed.promotion.id, promotionCode: sealed.promotion.code, promotionSealedAt: sealed.sealedAt }
}
