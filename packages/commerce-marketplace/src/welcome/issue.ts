import { welcomeRequestHash } from './identity.js'
import { and, eq, inArray, isNull, or } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import { bindReferralOnSignup, isSelfReferral, type BindReferralInput, evaluateReferralSignup } from '@openprim/affiliate'
import { fraudParties } from '@openprim/affiliate/fraud'
import { resolveProgramAttribution } from '../programs/clicks.js'
import { programClick } from '../programs/schema.js'
import type { Actor } from '@openprim/util/actor'
import { referralsTable, type Referral } from '@openprim/affiliate/schema'
import { databaseNow } from '../conversions/rows.js'
import { after } from '../conversions/validate.js'
import { readSignup, screening } from './evidence.js'
import { ReferralWelcomeError, safely } from './errors.js'
import { issueGift } from './promotion.js'
import { grantView, viewFor, type GrantRow } from './rows.js'
import { welcomeGrant } from './tables.js'
import type { WelcomeDbSchema } from './schema.js'
import type { IssueReferralWelcomeInput, ReferralWelcome, WelcomeDependencies, WelcomeReason } from './types.js'
import * as validate from './validate.js'

type SelectedProof = Pick<GrantRow, 'receiptId' | 'linkId' | 'beneficiaryUserId' | 'clickedAt' | 'receiptExpiresAt' | 'ipHash'>
const noAttribution: SelectedProof = { receiptId: null, linkId: null, beneficiaryUserId: null, clickedAt: null, receiptExpiresAt: null, ipHash: null }
function matchesReferral(row: Referral, userId: string, proof: SelectedProof): boolean {
  return row.refereeUserId === userId && row.referrerUserId === proof.beneficiaryUserId && row.linkId === proof.linkId && row.kind === 'referral'
    && (row.status === 'pending' || row.status === 'qualified') && row.refereePromoCodeId === null
    && row.clickedAt?.getTime() === proof.clickedAt?.getTime() && (row.ipHashReferee === null || row.ipHashReferee === proof.ipHash)
}

/** Durable new-customer binding and a sealed recipient gift; all effects share the authenticated source transaction. */
export async function issueReferralWelcome<S extends WelcomeDbSchema>(tx: PostgresTransaction<S>, deps: WelcomeDependencies<S>,
  actorInput: Actor, inputValue: IssueReferralWelcomeInput): Promise<ReferralWelcome> {
  getTransactionIdentity(tx)
  const actor = validate.actor(actorInput), input = validate.issue(inputValue)
  if (!actor.isAdmin && actor.userId !== input.userId) throw new ReferralWelcomeError('WELCOME_NOT_FOUND')
  return safely(() => tx.transaction(async scoped => {
    const facts = await readSignup(scoped, deps.source, input.userId)
    const identity = await validate.sourceIdentity(facts)
    const requestHash = await welcomeRequestHash(identity.sourceHash, input.policy)
    const findExisting = async (): Promise<GrantRow | undefined> => (await scoped.select().from(welcomeGrant)
      .where(eq(welcomeGrant.userId, input.userId)).limit(1))[0]
    const replay = (row: GrantRow): ReferralWelcome => {
      if (row.sourceHash !== identity.sourceHash || row.requestHash !== requestHash || row.programKey !== input.policy.programKey) throw new ReferralWelcomeError('WELCOME_CONFLICT')
      return viewFor(actor, grantView(row))
    }
    const existing = await findExisting()
    if (existing) return replay(existing)
    const now = await databaseNow(scoped)
    const { amountMinor, ...settings } = input.policy
    const base = { id: crypto.randomUUID(), userId: input.userId, programKey: input.policy.programKey,
      requestHash, sourceHash: identity.sourceHash, signupEventId: facts.signupEventId, signupAt: facts.createdAt,
      anchorReceiptId: facts.receiptId, visitorHash: identity.visitorHash, amountMinor, currency: input.policy.currency,
      policy: settings, expiresAt: after(facts.createdAt, input.policy.validForSeconds), createdAt: now, updatedAt: now }
    const insert = async (values: typeof welcomeGrant.$inferInsert): Promise<ReferralWelcome> => {
      const [row] = await scoped.insert(welcomeGrant).values(values).onConflictDoNothing({ target: welcomeGrant.userId }).returning()
      if (!row) throw new ReferralWelcomeError('WELCOME_CONFLICT')
      return viewFor(actor, grantView(row))
    }
    const exclude = (reason: WelcomeReason, proof: SelectedProof = noAttribution, referralId: string | null = null) => insert({ ...base, ...proof,
      referralId, bindingState: 'excluded', incentiveState: 'none', reason, promotionId: null, promotionCode: null, promotionSealedAt: null })
    if (now >= after(facts.createdAt, input.policy.signupWindowSeconds)) return exclude('SIGNUP_WINDOW_EXPIRED')
    const attribution = facts.receiptId === null || facts.visitorRef === null ? null : await resolveProgramAttribution(scoped, {
      receiptId: facts.receiptId, visitorRef: facts.visitorRef, programKey: input.policy.programKey, model: input.policy.attributionModel,
    })
    if (attribution === null || attribution.kind !== 'referral') return exclude('NO_ATTRIBUTION')
    if (attribution.clickedAt > facts.createdAt) return exclude('LATE_ATTRIBUTION')
    const [click] = await scoped.select().from(programClick).where(and(eq(programClick.id, attribution.receiptId),
      eq(programClick.linkId, attribution.linkId), eq(programClick.visitorHash, identity.visitorHash!))).limit(1)
    if (!click || click.createdAt.getTime() !== attribution.clickedAt.getTime()) throw new ReferralWelcomeError('WELCOME_INTEGRITY')
    const proof: SelectedProof = { receiptId: click.id, linkId: attribution.linkId, beneficiaryUserId: attribution.beneficiaryUserId,
      clickedAt: click.createdAt, receiptExpiresAt: click.expiresAt, ipHash: click.ipHash }
    const checks = screening(scoped, deps)
    if (isSelfReferral(await fraudParties(checks.host, { referrerUserId: attribution.beneficiaryUserId, refereeUserId: input.userId }))) return exclude('SELF_REFERRAL', proof)
    const [prior] = await scoped.select().from(referralsTable).where(eq(referralsTable.refereeUserId, input.userId)).for('update')
    if (prior && (!matchesReferral(prior, input.userId, proof) || prior.quarantinedAt !== null)) return exclude('REFERRAL_CONFLICT', proof)
    const args: BindReferralInput = { refereeUserId: input.userId, linkId: attribution.linkId, clickedAt: click.createdAt,
      refereeEmail: facts.email, refereePhone: facts.phone ?? undefined, visitorId: facts.visitorRef ?? undefined,
      ipHash: click.ipHash, cfBotScore: facts.cfBotScore ?? undefined, ...checks, requireScreening: true }
    let binding: Referral | null = prior ?? null
    if (prior) {
      const result = await evaluateReferralSignup(scoped, args, true)
      if (result.action === 'block') return exclude('FRAUD_BLOCK', proof)
      if (result.action === 'hold') {
        const [held] = await scoped.update(referralsTable).set({ quarantinedAt: now }).where(and(eq(referralsTable.id, prior.id),
          eq(referralsTable.refereeUserId, input.userId), eq(referralsTable.linkId, attribution.linkId),
          eq(referralsTable.referrerUserId, attribution.beneficiaryUserId), isNull(referralsTable.quarantinedAt),
          isNull(referralsTable.refereePromoCodeId), inArray(referralsTable.status, ['pending', 'qualified']))).returning()
        if (!held) throw new ReferralWelcomeError('WELCOME_INTEGRITY')
        binding = held
      }
    } else binding = await bindReferralOnSignup(scoped, args)
    if (!binding) return exclude('FRAUD_BLOCK', proof)
    const [locked] = await scoped.select().from(referralsTable).where(and(eq(referralsTable.id, binding.id), eq(referralsTable.refereeUserId, input.userId))).for('update')
    if (!locked || !matchesReferral(locked, input.userId, proof)) return exclude('REFERRAL_CONFLICT', proof)
    const raced = await findExisting()
    if (raced) return replay(raced)
    const [evidenced] = await scoped.update(referralsTable).set({ ipHashReferee: click.ipHash }).where(and(eq(referralsTable.id, locked.id),
      eq(referralsTable.refereeUserId, input.userId), eq(referralsTable.linkId, attribution.linkId),
      eq(referralsTable.referrerUserId, attribution.beneficiaryUserId), eq(referralsTable.clickedAt, click.createdAt),
      or(isNull(referralsTable.ipHashReferee), eq(referralsTable.ipHashReferee, click.ipHash)))).returning()
    if (!evidenced) throw new ReferralWelcomeError('WELCOME_INTEGRITY')
    if (evidenced.quarantinedAt !== null) return insert({ ...base, ...proof, referralId: evidenced.id,
      bindingState: 'held', incentiveState: 'pending', reason: 'FRAUD_HOLD', promotionId: null, promotionCode: null, promotionSealedAt: null })
    const outcome = await issueGift(scoped, { ...base, ...proof, referralId: evidenced.id }, await databaseNow(scoped))
    return insert({ ...base, ...proof, ...outcome })
  }))
}
