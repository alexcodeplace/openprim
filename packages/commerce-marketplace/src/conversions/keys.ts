import { invalid } from './errors.js'
import { amount, choice, uuid } from './validate.js'
import type { ProgramConversionOperation } from './types.js'

/** One canonical operation identity; the ledger separately owns its account journal key. */
export function buildProgramConversionOperationKey(conversionId: string, operation: ProgramConversionOperation, cumulativeMinor?: bigint): string {
  const id = uuid(conversionId, 'conversionId')
  const kind = choice(operation, ['credit', 'authorization', 'reversal'], 'operation')
  if (kind === 'reversal') {
    if (amount(cumulativeMinor, 'cumulativeMinor') === 0n) invalid('cumulativeMinor')
  } else if (cumulativeMinor !== undefined) invalid('cumulativeMinor')
  return `program-conversion:v1:${JSON.stringify([id, kind, cumulativeMinor?.toString() ?? null])}`
}
