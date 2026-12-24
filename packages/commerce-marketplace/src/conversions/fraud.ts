import { registerFraudAdapters, runFraudPipeline, type FraudAction, type ProgramEarnCtx } from '@openprim/affiliate/fraud'
import { copyFraudConfiguration } from './fraud-configuration.js'
import type { ProgramFraudHostStore } from './types.js'
import type { ConversionRow } from './rows.js'
import type { ProgramConversionsSchema } from './schema.js'
import type { PostgresTransaction } from '@openprim/db'
import { ProgramConversionError } from './errors.js'
import { conversionEvidence } from './evidence.js'
import * as validate from './validate.js'

function optionalEvidence(value: unknown, field: string): string | undefined {
  return value === null || value === undefined ? undefined : validate.text(value, field, 256)
}
export interface ScreeningResult { action: FraudAction; codes: string[]; missingConfig: boolean }
/** Existing detectors evaluate real stored conversion evidence; this is not a second fraud engine. */
export async function screenConversion<S extends ProgramConversionsSchema>(tx: PostgresTransaction<S>, host: ProgramFraudHostStore, row: ConversionRow, budget: bigint): Promise<ScreeningResult> {
  if (row.beneficiaryUserId === null) throw new ProgramConversionError('CONVERSION_INTEGRITY')
  const supplied = await host.getFraudConfig()
  if (supplied === null) return { action: 'hold', codes: [], missingConfig: true }
  const fraudConfig = copyFraudConfiguration(supplied)
  if (typeof host.getUserVisitorReference !== 'function') throw new ProgramConversionError('CONVERSION_INTEGRITY')
  const visitorBuyer = await host.getUserVisitorReference(row.buyerUserId)
  const visitorReferrer = await host.getUserVisitorReference(row.beneficiaryUserId)
  const cardBuyer = await host.getUserCardFingerprint(row.buyerUserId)
  const referrerCards = await host.listReferrerCardFingerprints(row.beneficiaryUserId)
  if (!Array.isArray(referrerCards) || referrerCards.length > 256 || visitorBuyer === undefined || visitorReferrer === undefined) throw new ProgramConversionError('CONVERSION_INTEGRITY')
  const ctx: ProgramEarnCtx = { db: tx, host, programConversionId: row.id,
    referrerUserId: row.beneficiaryUserId, refereeUserId: row.buyerUserId, purchaseId: row.checkoutId,
    currency: row.currency, platformNetMinor: budget, ...conversionEvidence(tx, row),
    visitorIdReferee: optionalEvidence(visitorBuyer, 'visitorReferee'), visitorIdReferrer: optionalEvidence(visitorReferrer, 'visitorReferrer'),
    cardFingerprintReferee: optionalEvidence(cardBuyer, 'cardFingerprint'),
    cardFingerprintReferrer: optionalEvidence(referrerCards[0], 'cardFingerprint') }
  registerFraudAdapters()
  const result = await runFraudPipeline({ point: 'EARN', ctx, userId: row.buyerUserId, fraudConfig, db: tx, persistEvents: false })
  const codes: string[] = []
  if (result.signals.length > 64) throw new ProgramConversionError('CONVERSION_INTEGRITY')
  for (const signal of result.signals) {
    if (!['pass', 'flag', 'hold', 'block'].includes(signal.action) || !Array.isArray(signal.codes) || signal.codes.length > 64) throw new ProgramConversionError('CONVERSION_INTEGRITY')
    for (const code of signal.codes) {
      if (typeof code !== 'string' || !/^[A-Za-z0-9_:-]{1,100}$/.test(code)) throw new ProgramConversionError('CONVERSION_INTEGRITY')
      codes.push(code)
    }
  }
  const unique = [...new Set(codes)].sort()
  if (unique.length > 64) throw new ProgramConversionError('CONVERSION_INTEGRITY')
  return { action: result.action, codes: unique, missingConfig: false }
}
