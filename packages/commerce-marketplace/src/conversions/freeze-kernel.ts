import { and, eq } from 'drizzle-orm'
import type { PostgresTransaction } from '@openprim/db'
import { computeCommission, isSelfVendorPurchase, type CommissionPolicy } from '@openprim/affiliate'
import { ProgramConversionError, safely } from './errors.js'
import { conversionView, databaseNow, readPurchase, type ConversionRow } from './rows.js'
import { programConversion, programConversionLine } from './tables.js'
import type { ProgramConversionsSchema } from './schema.js'
import type { FreezeProgramConversionDependencies, ProgramConversion, ProgramConversionReason, ProgramPurchaseLine, ProgramRewardPolicy } from './types.js'
import * as validate from './validate.js'

export interface FrozenAttributionProof {
  receiptId: string | null; linkId: string | null; beneficiaryUserId: string | null;
  ipHash: string | null; attributedAt: Date | null; receiptExpiresAt: Date | null
}
export interface FrozenAcquisition { proof: FrozenAttributionProof; deniedReason?: ProgramConversionReason }
export interface FreezeRequest {
  checkoutId: string; buyerUserId: string; policy: ProgramRewardPolicy; requestHash: string;
  visitorHash: string | null; signupGrantId: string | null
}
export const emptyProof: FrozenAttributionProof = { receiptId: null, linkId: null, beneficiaryUserId: null,
  ipHash: null, attributedAt: null, receiptExpiresAt: null }
function matchReplay(row: ConversionRow, requestHash: string, sourceHash: string): ProgramConversion {
  if (row.requestHash !== requestHash || row.sourceHash !== sourceHash) throw new ProgramConversionError('CONVERSION_CONFLICT')
  return conversionView(row)
}
function lineReward(line: ProgramPurchaseLine, beneficiary: string | null, buyer: string, resolver: CommissionPolicy['resolve'], rewardPolicy: ProgramRewardPolicy): bigint {
  if (beneficiary === null || (line.vendorOwnerUserId !== null
    && (isSelfVendorPurchase(beneficiary, line.vendorOwnerUserId) || isSelfVendorPurchase(buyer, line.vendorOwnerUserId)))) return 0n
  const policy: CommissionPolicy = {
    resolve(input) {
      let result: bigint
      try { result = resolver(input) }
      catch { throw new ProgramConversionError('CONVERSION_POLICY_INVALID') }
      if (typeof result !== 'bigint' || result < 0n || result > line.netMinor) throw new ProgramConversionError('CONVERSION_POLICY_INVALID')
      return result
    },
  }
  return computeCommission(policy, { amountPaidMinor: line.netMinor,
    context: { referrerId: beneficiary, refereeId: buyer, lineId: line.lineId, programKey: rewardPolicy.programKey, policyVersion: rewardPolicy.version, ...(line.productId === undefined ? {} : { productId: line.productId }) } })
}

/** The shared source/replay/commission/persistence body. Only module-owned wrappers supply acquisition. */
export async function freezeWithEvidence<S extends ProgramConversionsSchema>(
  tx: PostgresTransaction<S>, deps: FreezeProgramConversionDependencies<S>, input: FreezeRequest,
  acquire: (scoped: PostgresTransaction<S>) => Promise<FrozenAcquisition>,
): Promise<ProgramConversion> {
  const resolver = deps.commission.resolve.bind(deps.commission)
  return safely(() => tx.transaction(async scoped => {
    const facts = await readPurchase(scoped, deps.source, input.checkoutId, input.buyerUserId, input.policy.programKey)
    if (facts.currency !== input.policy.currency) throw new ProgramConversionError('CONVERSION_CONFLICT')
    const sourceHash = await validate.sourceHash(facts)
    const identity = and(eq(programConversion.checkoutId, input.checkoutId), eq(programConversion.programKey, input.policy.programKey), eq(programConversion.buyerUserId, input.buyerUserId))
    const [existing] = await scoped.select().from(programConversion).where(identity).limit(1)
    if (existing) return matchReplay(existing, input.requestHash, sourceHash)
    if (facts.state !== 'draft') throw new ProgramConversionError('CONVERSION_CONFLICT')
    const { proof, deniedReason } = await acquire(scoped)
    const beneficiary = proof.beneficiaryUserId
    const rewards = facts.lines.map(line => deniedReason ? 0n : lineReward(line, beneficiary, input.buyerUserId, resolver, input.policy))
    const nominalMinor = rewards.reduce((sum, value) => sum + value, 0n)
    if (nominalMinor > facts.rewardBudgetMinor || nominalMinor > validate.MAX_MINOR) throw new ProgramConversionError('CONVERSION_POLICY_INVALID')
    const now = await databaseNow(scoped)
    const [created] = await scoped.insert(programConversion).values({ checkoutId: input.checkoutId, buyerUserId: input.buyerUserId,
      programKey: input.policy.programKey, kind: input.policy.kind, currency: input.policy.currency, policy: input.policy,
      requestHash: input.requestHash, sourceHash, visitorHash: input.visitorHash, signupGrantId: input.signupGrantId, ...proof,
      nominalMinor, state: !deniedReason && proof.receiptId !== null && nominalMinor > 0n ? 'frozen' : 'excluded',
      reason: deniedReason ?? (proof.receiptId === null ? 'NO_ATTRIBUTION' : nominalMinor === 0n ? 'NO_ELIGIBLE_REWARD' : null),
      createdAt: now, updatedAt: now,
    }).onConflictDoNothing({ target: [programConversion.checkoutId, programConversion.programKey] }).returning()
    if (!created) {
      const [winner] = await scoped.select().from(programConversion).where(identity).limit(1)
      if (!winner) throw new ProgramConversionError('CONVERSION_CONFLICT')
      return matchReplay(winner, input.requestHash, sourceHash)
    }
    await scoped.insert(programConversionLine).values(facts.lines.map((line, position) => ({ conversionId: created.id, lineId: line.lineId, position,
      productId: line.productId ?? null, vendorId: line.vendorId, vendorOwnerUserId: line.vendorOwnerUserId,
      netMinor: line.netMinor, nominalMinor: rewards[position]! })))
    return conversionView(created)
  }))
}
