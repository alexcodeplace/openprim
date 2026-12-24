import { and, eq } from 'drizzle-orm'
import type { Querier, PostgresTransaction } from '@openprim/db'
import type { ProgramActor } from '../programs/types.js'
import { welcomeGrant, welcomeReview } from './tables.js'
import { ReferralWelcomeError, safely } from './errors.js'
import type { WelcomeDbSchema } from './schema.js'
import type { ReferralWelcome, ReferralWelcomePolicy, WelcomeTarget } from './types.js'
import * as validate from './validate.js'

export type GrantRow = typeof welcomeGrant.$inferSelect
export type ReviewRow = typeof welcomeReview.$inferSelect
export type GrantOutcome = Pick<GrantRow, 'bindingState' | 'incentiveState' | 'reason' | 'referralId' | 'promotionId' | 'promotionCode' | 'promotionSealedAt'>
export function grantView(row: GrantRow, result: GrantOutcome = row): ReferralWelcome {
  return { id: row.id, userId: row.userId, programKey: row.programKey, beneficiaryUserId: row.beneficiaryUserId,
    referralId: result.referralId, bindingState: result.bindingState, incentiveState: result.incentiveState,
    reason: result.reason, promotionId: result.promotionId, promotionCode: result.promotionCode,
    promotionSealedAt: result.promotionSealedAt === null ? null : new Date(result.promotionSealedAt),
    amountMinor: row.amountMinor, currency: row.currency, expiresAt: new Date(row.expiresAt), createdAt: new Date(row.createdAt) }
}
export function reviewView(row: GrantRow, review: ReviewRow): ReferralWelcome {
  return grantView(row, { bindingState: review.resultBindingState, incentiveState: review.resultIncentiveState,
    reason: review.resultReason, referralId: review.resultReferralId, promotionId: review.resultPromotionId,
    promotionCode: review.resultPromotionCode, promotionSealedAt: review.resultPromotionSealedAt })
}
export function storedPolicy(row: GrantRow): ReferralWelcomePolicy {
  try {
    const policy = validate.policy({ ...row.policy, amountMinor: row.amountMinor })
    if (policy.programKey !== row.programKey || policy.currency !== row.currency) throw new ReferralWelcomeError('WELCOME_INTEGRITY')
    return policy
  } catch { throw new ReferralWelcomeError('WELCOME_INTEGRITY') }
}
export async function lockGrant<S extends WelcomeDbSchema>(tx: PostgresTransaction<S>, id: string, userId: string): Promise<GrantRow> {
  const [row] = await tx.select().from(welcomeGrant).where(and(eq(welcomeGrant.id, id), eq(welcomeGrant.userId, userId))).for('update')
  if (!row) throw new ReferralWelcomeError('WELCOME_NOT_FOUND')
  return row
}
/** Coupons are visible only to their customer or an explicitly authenticated administrator. */
export async function getReferralWelcome<S extends WelcomeDbSchema>(q: Querier<S>, actorInput: ProgramActor, targetInput: WelcomeTarget): Promise<ReferralWelcome | null> {
  const actor = validate.actor(actorInput), target = validate.target(targetInput)
  if (!actor.isAdmin && actor.userId !== target.userId) return null
  return safely(async () => {
    const [row] = await q.select().from(welcomeGrant).where(and(eq(welcomeGrant.userId, target.userId), eq(welcomeGrant.programKey, target.programKey))).limit(1)
    return row ? grantView(row) : null
  })
}
