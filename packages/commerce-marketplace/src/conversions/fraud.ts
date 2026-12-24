import { registerFraudAdapters, runFraudPipeline, type AdapterConfig, type FraudAction, type FraudParties, type ProgramEarnCtx } from '@openprim/affiliate/fraud'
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
export interface ScreeningResult { action: FraudAction; codes: string[] }
/** Existing detectors evaluate real stored conversion evidence; this is not a second fraud engine. */
export async function screenConversion<S extends ProgramConversionsSchema>(tx: PostgresTransaction<S>, host: ProgramFraudHostStore,
  fraudConfig: Record<string, AdapterConfig>, parties: FraudParties, row: ConversionRow, budget: bigint): Promise<ScreeningResult> {
  const { referrer, referee } = parties
  if (referrer.visitorRef === undefined || referee.visitorRef === undefined) throw new ProgramConversionError('CONVERSION_INVALID_INPUT', 'fraudHost.users.visitorRef')
  const ctx: ProgramEarnCtx = { db: tx, host, ...parties, programConversionId: row.id, purchaseId: row.checkoutId,
    currency: row.currency, platformNetMinor: budget, ...conversionEvidence(tx, row),
    visitorIdReferee: optionalEvidence(referee.visitorRef, 'visitorReferee'), visitorIdReferrer: optionalEvidence(referrer.visitorRef, 'visitorReferrer') }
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
  return { action: result.action, codes: unique }
}
