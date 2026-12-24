import type { PostgresTransaction } from '@openprim/db'
import { authorizeAccountCredit, creditAccount, openAccount, reverseAccountCredit } from '@openprim/ledger/accounts'
import { ProgramConversionError } from './errors.js'
import { buildProgramConversionOperationKey } from './keys.js'
import type { ConversionProgress, ConversionRow } from './rows.js'
import type { ProgramConversionsSchema } from './schema.js'
import type { ProgramPurchaseFacts, ProgramRewardPolicy } from './types.js'
import { after } from './validate.js'

function withdrawalDate(policy: ProgramRewardPolicy, facts: ProgramPurchaseFacts): Date | null {
  if (policy.accountKind === 'credit' || policy.withdrawalAnchor === 'never') return null
  const anchor = policy.withdrawalAnchor === 'paid' ? facts.paidAt : facts.confirmedAt
  return anchor === null ? null : after(anchor, policy.withdrawalDelaySeconds)
}
/** Existing accounts own every journal, maturity, authorization and carried-debt effect. */
export async function projectExistingCredit<S extends ProgramConversionsSchema>(tx: PostgresTransaction<S>, row: ConversionRow, policy: ProgramRewardPolicy, facts: ProgramPurchaseFacts): Promise<ConversionProgress> {
  if (!row.accountId || !row.creditId || !row.beneficiaryUserId || row.creditedMinor + row.preCreditReversedMinor !== row.nominalMinor) throw new ProgramConversionError('CONVERSION_INTEGRITY')
  const desired = row.refundTargetMinor - row.preCreditReversedMinor
  if (desired < row.reversedMinor || desired > row.creditedMinor) throw new ProgramConversionError('CONVERSION_INTEGRITY')
  const account = { accountId: row.accountId, ownerRef: row.beneficiaryUserId }
  if (desired > row.reversedMinor) await reverseAccountCredit(tx, { ...account, creditId: row.creditId,
    operationId: buildProgramConversionOperationKey(row.id, 'reversal', row.refundTargetMinor),
    amountMinor: desired - row.reversedMinor, currency: row.currency })
  const expected = withdrawalDate(policy, facts)
  if (row.withdrawableAt !== null && expected?.getTime() !== row.withdrawableAt.getTime()) throw new ProgramConversionError('CONVERSION_CONFLICT')
  let withdrawableAt = row.withdrawableAt
  if (expected !== null && withdrawableAt === null && desired < row.creditedMinor) {
    await authorizeAccountCredit(tx, account, row.creditId, buildProgramConversionOperationKey(row.id, 'authorization'), expected)
    withdrawableAt = expected
  }
  return { reversedMinor: desired, withdrawableAt,
    state: desired === row.creditedMinor ? 'reversed' : 'credited', reason: desired === row.creditedMinor ? 'FULL_REFUND' : null }
}
export async function projectFirstCredit<S extends ProgramConversionsSchema>(tx: PostgresTransaction<S>, row: ConversionRow, policy: ProgramRewardPolicy, facts: ProgramPurchaseFacts): Promise<ConversionProgress> {
  if (row.beneficiaryUserId === null || facts.paidAt === null || !row.qualificationClaimed) throw new ProgramConversionError('CONVERSION_INTEGRITY')
  const amountMinor = row.nominalMinor - row.refundTargetMinor
  if (amountMinor === 0n) return { state: 'reversed', reason: 'FULL_REFUND', preCreditReversedMinor: row.refundTargetMinor }
  if (amountMinor < 0n) throw new ProgramConversionError('CONVERSION_INTEGRITY')
  const anchor = policy.maturityAnchor === 'paid' ? facts.paidAt : facts.confirmedAt
  if (anchor === null) return { state: 'waiting', reason: 'CONFIRMATION_REQUIRED' }
  const matureAt = after(anchor, policy.holdSeconds), withdrawableAt = withdrawalDate(policy, facts)
  const account = await openAccount(tx, { ownerRef: row.beneficiaryUserId, purpose: policy.accountPurpose, currency: row.currency, kind: policy.accountKind })
  const credit = await creditAccount(tx, { accountId: account.id, ownerRef: row.beneficiaryUserId,
    operationId: buildProgramConversionOperationKey(row.id, 'credit'), amountMinor, currency: row.currency,
    sourceType: 'program_conversion', sourceId: row.id, matureAt, withdrawableAt })
  return { accountId: account.id, creditId: credit.id, creditedMinor: credit.amountMinor,
    preCreditReversedMinor: row.refundTargetMinor, matureAt: credit.matureAt, withdrawableAt: credit.withdrawableAt,
    state: 'credited', reason: null }
}
