import { and, eq } from 'drizzle-orm'
import type { PostgresTransaction, Querier } from '@openprim/db'
import { welcomeGrant } from '../welcome/tables.js'
import { normalizeWelcomePolicy } from '../welcome/policy.js'
import { signupSourceHash, welcomeRequestHash } from '../welcome/identity.js'
import { referralLinksTable, referralsTable } from '@openprim/affiliate/schema'
import { programClick } from '../programs/schema.js'
import type { ProgramConversionsSchema } from './schema.js'
import type { ProgramRewardPolicy } from './types.js'
import type { FrozenAttributionProof } from './freeze-kernel.js'
import { isProgramConversionError, ProgramConversionError } from './errors.js'
import * as validate from './validate.js'

type SignupGrant = typeof welcomeGrant.$inferSelect
export interface SignupGrantIdentity {
  id: string; userId: string; programKey: string; requestHash: string; sourceHash: string;
  visitorHash: string | null; policy: ProgramRewardPolicy
}
export interface SignupGrantEvidence extends SignupGrantIdentity {
  proof: FrozenAttributionProof
  disposition: 'accepted' | 'held' | 'rejected'
}
async function identity(row: SignupGrant): Promise<SignupGrantIdentity> {
  try {
    const policy = normalizeWelcomePolicy({ ...row.policy, amountMinor: row.amountMinor })
    if (row.id !== validate.uuid(row.id, 'grantId') || row.userId !== validate.uuid(row.userId, 'buyerUserId')
      || policy.programKey !== row.programKey || policy.currency !== row.currency || policy.reward.kind !== 'referral') throw new ProgramConversionError('CONVERSION_INTEGRITY')
    const visitorHash = row.visitorHash
    if ((visitorHash !== null && !/^[a-f0-9]{64}$/.test(visitorHash)) || (row.anchorReceiptId !== null && visitorHash === null)) throw new ProgramConversionError('CONVERSION_INTEGRITY')
    const sourceHash = await signupSourceHash({ userId: row.userId, signupEventId: row.signupEventId,
      createdAt: validate.date(row.signupAt, 'signupAt'), receiptId: row.anchorReceiptId, visitorHash })
    if (sourceHash !== row.sourceHash || await welcomeRequestHash(sourceHash, policy) !== row.requestHash) throw new ProgramConversionError('CONVERSION_CONFLICT')
    return { id: row.id, userId: row.userId, programKey: row.programKey, requestHash: row.requestHash, sourceHash,
      visitorHash, policy: policy.reward }
  } catch (error) {
    if (isProgramConversionError(error) && error.code === 'CONVERSION_CONFLICT') throw error
    throw new ProgramConversionError('CONVERSION_INTEGRITY')
  }
}
/** Private identity read only. Public welcome wrappers already enforce caller/target access. */
export async function readSignupGrantIdentity<S extends ProgramConversionsSchema>(q: Querier<S>, userId: string, programKey: string): Promise<SignupGrantIdentity | null> {
  const [row] = await q.select().from(welcomeGrant).where(and(eq(welcomeGrant.userId, userId), eq(welcomeGrant.programKey, programKey))).limit(1)
  return row ? identity(row) : null
}
export function signupConversionRequestHash(grant: SignupGrantIdentity, checkoutId: string): Promise<string> {
  return validate.hash(['signup-grant:v1', grant.id, grant.requestHash, checkoutId, grant.userId, grant.policy])
}
/** Acquire only actual module-owned binding evidence after the authoritative purchase lock. */
export async function lockSignupGrantEvidence<S extends ProgramConversionsSchema>(tx: PostgresTransaction<S>,
  grantId: string, buyerUserId: string, programKey: string): Promise<SignupGrantEvidence> {
  const predicate = and(eq(welcomeGrant.id, grantId), eq(welcomeGrant.userId, buyerUserId), eq(welcomeGrant.programKey, programKey))
  const [initial] = await tx.select({ linkId: welcomeGrant.linkId, referralId: welcomeGrant.referralId,
    ownerId: welcomeGrant.beneficiaryUserId }).from(welcomeGrant).where(predicate).limit(1)
  if (!initial) throw new ProgramConversionError('CONVERSION_CONFLICT')
  const [link] = initial.linkId === null ? [] : await tx.select().from(referralLinksTable).where(and(eq(referralLinksTable.id, initial.linkId),
    eq(referralLinksTable.kind, 'referral'), eq(referralLinksTable.programKey, programKey))).for('update')
  const [referral] = initial.referralId === null ? [] : await tx.select().from(referralsTable).where(and(eq(referralsTable.id, initial.referralId),
    eq(referralsTable.refereeUserId, buyerUserId), eq(referralsTable.kind, 'referral'))).for('update')
  const [row] = await tx.select().from(welcomeGrant).where(predicate).for('update')
  if (!row || row.linkId !== initial.linkId || row.referralId !== initial.referralId || row.beneficiaryUserId !== initial.ownerId) throw new ProgramConversionError('CONVERSION_CONFLICT')
  const base = await identity(row)
  if (!['accepted', 'held', 'excluded', 'rejected'].includes(row.bindingState)) throw new ProgramConversionError('CONVERSION_INTEGRITY')
  let disposition: SignupGrantEvidence['disposition'] = row.bindingState === 'accepted' ? 'accepted' : row.bindingState === 'held' ? 'held' : 'rejected'
  if (row.receiptId === null) {
    if (row.linkId !== null || row.referralId !== null || row.beneficiaryUserId !== null || row.ipHash !== null || row.clickedAt !== null
      || row.receiptExpiresAt !== null || disposition !== 'rejected') throw new ProgramConversionError('CONVERSION_INTEGRITY')
    return { ...base, disposition, proof: { receiptId: null, linkId: null, beneficiaryUserId: null, ipHash: null, attributedAt: null, receiptExpiresAt: null } }
  }
  if (!link || link.ownerUserId !== row.beneficiaryUserId || row.visitorHash === null || row.clickedAt === null
    || row.receiptExpiresAt === null || row.ipHash === null) throw new ProgramConversionError('CONVERSION_CONFLICT')
  const [click] = await tx.select().from(programClick).where(and(eq(programClick.id, row.receiptId), eq(programClick.linkId, link.id),
    eq(programClick.visitorHash, row.visitorHash))).limit(1)
  if (!click || click.ipHash !== row.ipHash || click.createdAt.getTime() !== row.clickedAt.getTime()
    || click.expiresAt.getTime() !== row.receiptExpiresAt.getTime() || row.clickedAt > row.signupAt) throw new ProgramConversionError('CONVERSION_CONFLICT')
  if (row.referralId !== null) {
    if (!referral || referral.linkId !== link.id || referral.referrerUserId !== link.ownerUserId
      || referral.clickedAt?.getTime() !== row.clickedAt.getTime() || referral.ipHashReferee !== row.ipHash) throw new ProgramConversionError('CONVERSION_CONFLICT')
    if (referral.status === 'rejected') disposition = 'rejected'
    else if (referral.quarantinedAt !== null || referral.status === 'quarantined') {
      if (disposition !== 'rejected') disposition = 'held'
    } else if (!['pending', 'qualified'].includes(referral.status)) throw new ProgramConversionError('CONVERSION_INTEGRITY')
  } else if (disposition !== 'rejected') throw new ProgramConversionError('CONVERSION_INTEGRITY')
  return { ...base, disposition, proof: { receiptId: click.id, linkId: link.id, beneficiaryUserId: link.ownerUserId,
    ipHash: click.ipHash, attributedAt: new Date(click.createdAt), receiptExpiresAt: new Date(click.expiresAt) } }
}
