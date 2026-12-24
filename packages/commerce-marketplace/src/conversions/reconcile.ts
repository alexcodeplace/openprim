import { lockSignupGrantEvidence, signupConversionRequestHash } from './signup-evidence.js'
import { and, eq, lt, sql } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import { isSelfReferral } from '@openprim/affiliate'
import { fraudParties } from '@openprim/affiliate/fraud'
import { lockEnrollment } from '../programs/rows.js'
import { ProgramConversionError, safely } from './errors.js'
import { projectExistingCredit, projectFirstCredit } from './account-effects.js'
import { screenConversion } from './fraud.js'
import { copyFraudConfiguration } from './fraud-configuration.js'
import { synchronizeRefundLines } from './refunds.js'
import { conversionView, loadConversion, readPurchase, savedPolicy, updateProgress, type ConversionProgress } from './rows.js'
import { programBuyerUsage } from './tables.js'
import type { ProgramConversionsSchema } from './schema.js'
import type { ProgramConversion, ProgramConversionTarget, ReconcileProgramConversionDependencies } from './types.js'
import * as validate from './validate.js'

/** Project verified source facts into the existing ledger, serialized source -> usage -> membership -> conversion -> account. */
export async function reconcileProgramConversion<S extends ProgramConversionsSchema>(
  tx: PostgresTransaction<S>, deps: ReconcileProgramConversionDependencies<S>, targetValue: ProgramConversionTarget,
): Promise<ProgramConversion> {
  getTransactionIdentity(tx)
  const target = validate.target(targetValue)
  validate.object(deps, 'dependencies')
  if (typeof deps.fraudHost !== 'function') throw new ProgramConversionError('CONVERSION_INVALID_INPUT', 'fraudHost')
  return safely(() => tx.transaction(async scoped => {
    // Identity-only discovery does not authorize effects; recheck this exact tuple under the source locks.
    const initial = await loadConversion(scoped, target)
    const facts = await readPurchase(scoped, deps.source, target.checkoutId, target.buyerUserId, initial.programKey)
    const sourceHash = await validate.sourceHash(facts)
    const usageIdentity = and(eq(programBuyerUsage.programKey, initial.programKey), eq(programBuyerUsage.buyerUserId, target.buyerUserId))
    let usage: typeof programBuyerUsage.$inferSelect | undefined
    if (facts.state === 'paid' && initial.beneficiaryUserId !== null && initial.nominalMinor > 0n) {
      await scoped.insert(programBuyerUsage).values({ programKey: initial.programKey, buyerUserId: target.buyerUserId }).onConflictDoNothing()
      const [lockedUsage] = await scoped.select().from(programBuyerUsage).where(usageIdentity).for('update')
      usage = lockedUsage
      if (!usage) throw new ProgramConversionError('CONVERSION_INTEGRITY')
    }
    const signupEvidence = initial.signupGrantId === null ? null : await lockSignupGrantEvidence(scoped, initial.signupGrantId, target.buyerUserId, initial.programKey)
    const member = facts.state === 'paid' && initial.kind === 'affiliate' && initial.beneficiaryUserId !== null
      ? await lockEnrollment(scoped, initial.beneficiaryUserId) : undefined
    let row = await loadConversion(scoped, target, true)
    if (row.sourceHash !== sourceHash || row.requestHash !== initial.requestHash || row.beneficiaryUserId !== initial.beneficiaryUserId || row.signupGrantId !== initial.signupGrantId) throw new ProgramConversionError('CONVERSION_CONFLICT')
    const policy = savedPolicy(row)
    if (signupEvidence !== null) {
      const proof = signupEvidence.proof
      if (await signupConversionRequestHash(signupEvidence, row.checkoutId) !== row.requestHash
        || validate.serialize(signupEvidence.policy) !== validate.serialize(policy) || signupEvidence.visitorHash !== row.visitorHash
        || proof.receiptId !== row.receiptId || proof.linkId !== row.linkId || proof.beneficiaryUserId !== row.beneficiaryUserId
        || proof.ipHash !== row.ipHash || proof.attributedAt?.getTime() !== row.attributedAt?.getTime()
        || proof.receiptExpiresAt?.getTime() !== row.receiptExpiresAt?.getTime()) throw new ProgramConversionError('CONVERSION_CONFLICT')
    }
    if (row.paidAt !== null && (row.paidAt.getTime() !== facts.paidAt?.getTime() || row.paymentRef !== facts.paymentRef)) throw new ProgramConversionError('CONVERSION_CONFLICT')
    if (row.confirmedAt !== null && (row.confirmedAt.getTime() !== facts.confirmedAt?.getTime() || row.confirmationRef !== facts.confirmationRef)) throw new ProgramConversionError('CONVERSION_CONFLICT')
    if (row.state === 'cancelled' && facts.state === 'paid') throw new ProgramConversionError('CONVERSION_CONFLICT')
    const refundTargetMinor = await synchronizeRefundLines(scoped, row, facts)
    row = await updateProgress(scoped, row, { paidAt: facts.paidAt, paymentRef: facts.paymentRef,
      confirmedAt: facts.confirmedAt, confirmationRef: facts.confirmationRef, refundTargetMinor })
    const finish = async (changes: ConversionProgress): Promise<ProgramConversion> => conversionView(await updateProgress(scoped, row, changes))
    if (row.creditId !== null) {
      if (!usage || usage.qualifyingOrders < 1 || !row.qualificationClaimed) throw new ProgramConversionError('CONVERSION_INTEGRITY')
      return finish(await projectExistingCredit(scoped, row, policy, facts))
    }
    if (row.state === 'excluded' || row.state === 'cancelled' || row.state === 'reversed') return conversionView(row)
    if (facts.state === 'cancelled') return finish({ state: 'cancelled', reason: null })
    if (facts.state !== 'paid') return finish({ state: 'waiting', reason: null })
    if (signupEvidence?.disposition === 'rejected') return finish({ state: 'excluded', reason: 'SIGNUP_BINDING_REJECTED' })
    if (signupEvidence?.disposition === 'held') return finish({ state: 'held', reason: 'SIGNUP_BINDING_HELD' })
    if (row.beneficiaryUserId === null || row.attributedAt === null || facts.paidAt === null || !usage) throw new ProgramConversionError('CONVERSION_INTEGRITY')
    if (policy.firstPurchaseOnly && facts.firstPaidPurchase === null) return finish({ state: 'held', reason: 'FIRST_PURCHASE_PENDING' })
    if (policy.firstPurchaseOnly && !facts.firstPaidPurchase) return finish({ state: 'excluded', reason: 'NOT_FIRST_PURCHASE' })
    if (facts.paidAt >= validate.after(row.attributedAt, policy.earningWindowSeconds)) return finish({ state: 'excluded', reason: 'EARNING_WINDOW_EXPIRED' })
    const host = deps.fraudHost(scoped)
    const parties = await fraudParties(host, { referrerUserId: row.beneficiaryUserId, refereeUserId: row.buyerUserId })
    if (isSelfReferral(parties)) return finish({ state: 'excluded', reason: 'SELF_REFERRAL' })
    if (!row.qualificationClaimed) {
      const [claimed] = await scoped.update(programBuyerUsage).set({ qualifyingOrders: sql`${programBuyerUsage.qualifyingOrders} + 1` })
        .where(and(usageIdentity, lt(programBuyerUsage.qualifyingOrders, policy.maxOrdersPerBuyer))).returning()
      if (!claimed) return finish({ state: 'excluded', reason: 'ORDER_LIMIT' })
      row = await updateProgress(scoped, row, { qualificationClaimed: true })
    } else if (usage.qualifyingOrders < 1) throw new ProgramConversionError('CONVERSION_INTEGRITY')
    if (policy.kind === 'affiliate' && (!member || member.status !== 'active')) return finish({ state: 'held', reason: 'MEMBERSHIP_INACTIVE' })
    const screening = await screenConversion(scoped, host, copyFraudConfiguration(deps.fraudConfig), parties, row, facts.rewardBudgetMinor)
    if (screening.action === 'hold' || screening.action === 'block') return finish({ state: 'held',
      reason: screening.action === 'hold' ? 'FRAUD_HOLD' : 'FRAUD_BLOCK', signalCodes: screening.codes })
    return finish({ ...await projectFirstCredit(scoped, row, policy, facts), signalCodes: screening.codes })
  }))
}
