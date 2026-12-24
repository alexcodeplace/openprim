import { and, eq, sql } from 'drizzle-orm'
import type { PostgresTransaction, Querier } from '@openprim/db'
import { programConversion } from './tables.js'
import type { ProgramConversionsSchema } from './schema.js'
import type { ProgramConversion, ProgramConversionTarget, ProgramPurchaseFacts, ProgramPurchaseReader, ProgramRewardPolicy } from './types.js'
import { invalid, isProgramConversionError, ProgramConversionError } from './errors.js'
import * as validate from './validate.js'

export type ConversionRow = typeof programConversion.$inferSelect
export type ConversionProgress = Partial<Pick<ConversionRow, 'state' | 'reason' | 'signalCodes' | 'paidAt' | 'paymentRef'
  | 'confirmedAt' | 'confirmationRef' | 'creditedMinor' | 'reversedMinor' | 'preCreditReversedMinor' | 'refundTargetMinor'
  | 'qualificationClaimed' | 'accountId' | 'creditId' | 'matureAt' | 'withdrawableAt'>>
const states = ['frozen', 'waiting', 'held', 'credited', 'reversed', 'excluded', 'cancelled']
const reasons = ['NO_ATTRIBUTION', 'NO_ELIGIBLE_REWARD', 'SELF_REFERRAL', 'FIRST_PURCHASE_PENDING', 'NOT_FIRST_PURCHASE',
  'ORDER_LIMIT', 'EARNING_WINDOW_EXPIRED', 'MEMBERSHIP_INACTIVE', 'FRAUD_CONFIG_MISSING', 'FRAUD_HOLD', 'FRAUD_BLOCK',
  'CONFIRMATION_REQUIRED', 'FULL_REFUND', 'SIGNUP_BINDING_HELD', 'SIGNUP_BINDING_REJECTED']
export function conversionView(row: ConversionRow): ProgramConversion {
  if (!states.includes(row.state) || (row.reason !== null && !reasons.includes(row.reason))
    || !Array.isArray(row.signalCodes) || row.signalCodes.length > 64
    || Array.from(row.signalCodes).some(code => typeof code !== 'string' || !/^[A-Za-z0-9_:-]{1,100}$/.test(code))) {
    throw new ProgramConversionError('CONVERSION_INTEGRITY')
  }
  return { id: row.id, checkoutId: row.checkoutId, programKey: row.programKey, kind: row.kind,
    beneficiaryUserId: row.beneficiaryUserId, state: row.state, currency: row.currency,
    nominalMinor: row.nominalMinor, creditedMinor: row.creditedMinor, reversedMinor: row.reversedMinor,
    reason: row.reason, signalCodes: [...row.signalCodes], accountId: row.accountId, creditId: row.creditId,
    matureAt: row.matureAt === null ? null : new Date(row.matureAt),
    withdrawableAt: row.withdrawableAt === null ? null : new Date(row.withdrawableAt), createdAt: new Date(row.createdAt) }
}
export function savedPolicy(row: ConversionRow): ProgramRewardPolicy {
  try {
    const policy = validate.policy(row.policy)
    if (policy.programKey !== row.programKey || policy.kind !== row.kind || policy.currency !== row.currency) throw new ProgramConversionError('CONVERSION_INTEGRITY')
    return policy
  } catch { throw new ProgramConversionError('CONVERSION_INTEGRITY') }
}
export function targetPredicate(target: ProgramConversionTarget) {
  return and(eq(programConversion.id, target.conversionId), eq(programConversion.checkoutId, target.checkoutId), eq(programConversion.buyerUserId, target.buyerUserId))
}
export async function loadConversion<S extends ProgramConversionsSchema>(q: Querier<S>, target: ProgramConversionTarget, lock = false): Promise<ConversionRow> {
  const query = q.select().from(programConversion).where(targetPredicate(target)).limit(1)
  const [row] = await (lock ? query.for('update') : query)
  if (!row) throw new ProgramConversionError('CONVERSION_NOT_FOUND')
  return row
}
export async function databaseNow<S extends ProgramConversionsSchema>(q: Querier<S>): Promise<Date> {
  const result: unknown = await q.execute(sql`SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::text AS now`)
  const rows = Array.isArray(result) ? result : (result as { rows?: unknown[] })?.rows
  const value = rows?.[0] as { now?: unknown } | undefined
  if (typeof value?.now !== 'string' || !/^-?\d{1,16}$/.test(value.now)) throw new ProgramConversionError('CONVERSION_INTEGRITY')
  const millis = Number(value.now), date = new Date(millis)
  if (!Number.isSafeInteger(millis) || !Number.isFinite(date.getTime())) throw new ProgramConversionError('CONVERSION_INTEGRITY')
  return date
}
export async function readPurchase<S extends ProgramConversionsSchema>(tx: PostgresTransaction<S>, reader: ProgramPurchaseReader<S>,
  checkoutId: string, buyerUserId: string, programKey: string): Promise<ProgramPurchaseFacts> {
  if (!reader || typeof reader.readPurchase !== 'function') invalid('source')
  const value = await reader.readPurchase(tx, checkoutId, programKey)
  if (!value || value.checkoutId !== checkoutId || typeof value.buyerUserId !== 'string' || value.buyerUserId.toLowerCase() !== buyerUserId) throw new ProgramConversionError('CONVERSION_NOT_FOUND')
  try { return validate.facts(value) }
  catch (error) {
    if (isProgramConversionError(error)) throw new ProgramConversionError('CONVERSION_INTEGRITY')
    throw error
  }
}
export async function updateProgress<S extends ProgramConversionsSchema>(tx: PostgresTransaction<S>, row: ConversionRow, changes: ConversionProgress): Promise<ConversionRow> {
  const [updated] = await tx.update(programConversion).set({ ...changes, updatedAt: await databaseNow(tx) })
    .where(and(targetPredicate({ conversionId: row.id, checkoutId: row.checkoutId, buyerUserId: row.buyerUserId }), eq(programConversion.state, row.state))).returning()
  if (!updated) throw new ProgramConversionError('CONVERSION_INTEGRITY')
  return updated
}
