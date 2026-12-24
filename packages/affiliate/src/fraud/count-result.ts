import { FraudContextError } from './errors.js'

/** PostgreSQL COUNT returns exactly one row. */
export function countResult(rows: readonly Record<string, unknown>[]): number {
  if (rows.length !== 1) throw new FraudContextError('count')
  const count = rows[0]?.cnt
  if (typeof count !== 'string' && typeof count !== 'number' && typeof count !== 'bigint') throw new FraudContextError('count')
  if (typeof count === 'string' && !/^[0-9]{1,16}$/.test(count)) throw new FraudContextError('count')
  if (typeof count === 'bigint' && (count < 0n || count > BigInt(Number.MAX_SAFE_INTEGER))) throw new FraudContextError('count')
  const value = Number(count)
  if (!Number.isSafeInteger(value) || value < 0) throw new FraudContextError('count')
  return value
}
