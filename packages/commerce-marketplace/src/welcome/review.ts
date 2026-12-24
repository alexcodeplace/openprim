import { and, eq, inArray, isNull } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import type { Actor } from '@openprim/util/actor'
import { programClick } from '../programs/schema.js'
import { referralLinksTable, referralsTable } from '@openprim/affiliate/schema'
import { isSelfReferral, type BindReferralInput, evaluateReferralSignup } from '@openprim/affiliate'
import { fraudParties } from '@openprim/affiliate/fraud'
import { databaseNow } from '../conversions/rows.js'
import { readSignup, screening } from './evidence.js'
import { ReferralWelcomeError, safely } from './errors.js'
import { issueGift } from './promotion.js'
import { grantView, lockGrant, reviewView, storedPolicy, type GrantOutcome } from './rows.js'
import { welcomeGrant, welcomeReview } from './tables.js'
import type { WelcomeDbSchema } from './schema.js'
import type { ReferralWelcome, ReviewReferralWelcomeInput, WelcomeDependencies } from './types.js'
import * as validate from './validate.js'

/** Re-evaluate the original held registration; the administrator cannot waive identity or current screening. */
export async function reviewReferralWelcome<S extends WelcomeDbSchema>(tx: PostgresTransaction<S>, deps: WelcomeDependencies<S>,
  actorInput: Actor, inputValue: ReviewReferralWelcomeInput): Promise<ReferralWelcome> {
  getTransactionIdentity(tx)
  const actor = validate.actor(actorInput), input = validate.review(inputValue)
  if (!actor.isAdmin) throw new ReferralWelcomeError('WELCOME_NOT_FOUND')
  const reviewerId = validate.reviewerId(actor)
  return safely(() => tx.transaction(async scoped => {
    const [identity] = await scoped.select({ userId: welcomeGrant.userId, linkId: welcomeGrant.linkId,
      referralId: welcomeGrant.referralId, beneficiaryUserId: welcomeGrant.beneficiaryUserId }).from(welcomeGrant)
      .where(eq(welcomeGrant.id, input.grantId)).limit(1)
    if (!identity) throw new ReferralWelcomeError('WELCOME_NOT_FOUND')
    const facts = await readSignup(scoped, deps.source, identity.userId)
    const source = await validate.sourceIdentity(facts)
    if (identity.linkId === null || identity.referralId === null || identity.beneficiaryUserId === null) throw new ReferralWelcomeError('WELCOME_REVIEW_REQUIRED')
    const [link] = await scoped.select().from(referralLinksTable).where(and(eq(referralLinksTable.id, identity.linkId),
      eq(referralLinksTable.ownerUserId, identity.beneficiaryUserId), eq(referralLinksTable.kind, 'referral'))).for('update')
    const bindingPredicate = and(eq(referralsTable.id, identity.referralId), eq(referralsTable.refereeUserId, identity.userId),
      eq(referralsTable.referrerUserId, identity.beneficiaryUserId), eq(referralsTable.linkId, identity.linkId), eq(referralsTable.kind, 'referral'))
    const [binding] = await scoped.select().from(referralsTable).where(bindingPredicate).for('update')
    const grant = await lockGrant(scoped, input.grantId, identity.userId)
    if (grant.sourceHash !== source.sourceHash || grant.visitorHash !== source.visitorHash || grant.linkId !== identity.linkId
      || grant.referralId !== identity.referralId || grant.beneficiaryUserId !== identity.beneficiaryUserId) throw new ReferralWelcomeError('WELCOME_CONFLICT')
    if (!link || !binding || link.programKey !== grant.programKey || grant.receiptId === null || source.visitorHash === null
      || grant.clickedAt === null || grant.receiptExpiresAt === null || grant.ipHash === null) throw new ReferralWelcomeError('WELCOME_INTEGRITY')
    const [click] = await scoped.select().from(programClick).where(and(eq(programClick.id, grant.receiptId),
      eq(programClick.linkId, link.id), eq(programClick.visitorHash, source.visitorHash))).limit(1)
    if (!click || click.createdAt.getTime() !== grant.clickedAt.getTime() || click.expiresAt.getTime() !== grant.receiptExpiresAt.getTime()
      || click.ipHash !== grant.ipHash || binding.clickedAt?.getTime() !== grant.clickedAt.getTime() || binding.ipHashReferee !== grant.ipHash) {
      throw new ReferralWelcomeError('WELCOME_CONFLICT')
    }
    storedPolicy(grant)
    const [prior] = await scoped.select().from(welcomeReview).where(and(eq(welcomeReview.grantId, grant.id), eq(welcomeReview.operationId, input.operationId))).limit(1)
    if (prior) {
      if (prior.actorUserId !== reviewerId || prior.action !== input.action || prior.reason !== input.reason) throw new ReferralWelcomeError('WELCOME_CONFLICT')
      return reviewView(grant, prior)
    }
    if (grant.bindingState !== 'held') throw new ReferralWelcomeError('WELCOME_REVIEW_REQUIRED')
    if (binding.quarantinedAt === null || !['pending', 'qualified', 'quarantined'].includes(binding.status)
      || binding.refereePromoCodeId !== null) throw new ReferralWelcomeError('WELCOME_CONFLICT')
    const now = await databaseNow(scoped)
    let outcome: GrantOutcome = { bindingState: 'held', incentiveState: 'pending', reason: 'FRAUD_HOLD', referralId: binding.id,
      promotionId: null, promotionCode: null, promotionSealedAt: null }
    const heldPredicate = and(bindingPredicate, eq(referralsTable.quarantinedAt, binding.quarantinedAt),
      isNull(referralsTable.refereePromoCodeId), inArray(referralsTable.status, ['pending', 'qualified', 'quarantined']))
    if (input.action === 'reject') {
      const [rejected] = await scoped.update(referralsTable).set({ status: 'rejected' }).where(heldPredicate).returning({ id: referralsTable.id })
      if (!rejected) throw new ReferralWelcomeError('WELCOME_INTEGRITY')
      outcome = { ...outcome, bindingState: 'rejected', incentiveState: 'none', reason: 'REVIEW_REJECTED' }
    } else {
      const checks = screening(scoped, deps)
      if (isSelfReferral(await fraudParties(checks.host, { referrerUserId: identity.beneficiaryUserId, refereeUserId: identity.userId }))) outcome.reason = 'SELF_REFERRAL'
      else {
        const args: BindReferralInput = { refereeUserId: identity.userId, linkId: identity.linkId, clickedAt: grant.clickedAt,
          refereeEmail: facts.email, refereePhone: facts.phone ?? undefined, visitorId: facts.visitorRef ?? undefined,
          ipHash: grant.ipHash, cfBotScore: facts.cfBotScore ?? undefined, ...checks, requireScreening: true }
        const result = await evaluateReferralSignup(scoped, args, true)
        if (result.action === 'hold' || result.action === 'block') outcome.reason = result.action === 'hold' ? 'FRAUD_HOLD' : 'FRAUD_BLOCK'
        else {
          const [cleared] = await scoped.update(referralsTable).set({ quarantinedAt: null, status: binding.status === 'quarantined' ? 'pending' : binding.status })
            .where(heldPredicate).returning({ id: referralsTable.id })
          if (!cleared) throw new ReferralWelcomeError('WELCOME_INTEGRITY')
          outcome = await issueGift(scoped, grant, await databaseNow(scoped))
        }
      }
    }
    const [updated] = await scoped.update(welcomeGrant).set({ ...outcome, updatedAt: now }).where(and(eq(welcomeGrant.id, grant.id),
      eq(welcomeGrant.userId, identity.userId), eq(welcomeGrant.bindingState, 'held'))).returning()
    if (!updated) throw new ReferralWelcomeError('WELCOME_INTEGRITY')
    const [review] = await scoped.insert(welcomeReview).values({ grantId: grant.id, operationId: input.operationId, actorUserId: reviewerId,
      action: input.action, reason: input.reason, resultBindingState: outcome.bindingState, resultIncentiveState: outcome.incentiveState,
      resultReason: outcome.reason, resultReferralId: outcome.referralId, resultPromotionId: outcome.promotionId,
      resultPromotionCode: outcome.promotionCode, resultPromotionSealedAt: outcome.promotionSealedAt, reviewedAt: now }).returning()
    if (!review) throw new ReferralWelcomeError('WELCOME_INTEGRITY')
    return grantView(updated)
  }))
}
