import { isStockReservationError, StockReservationError } from './commitment-errors.js'

/** serialization_failure and deadlock_detected: Postgres undid the transaction because of another one. */
const CONFLICTS = ['40001', '40P01']

/** Drivers put the code on the error itself, and Drizzle wraps that error as the cause of its own. */
function conflictCode(error: unknown): string | undefined {
  let current = error
  for (let depth = 0; depth < 8 && typeof current === 'object' && current !== null; depth++) {
    const { code, cause } = current as { code?: unknown; cause?: unknown }
    if (typeof code === 'string' && CONFLICTS.includes(code)) return code
    current = cause
  }
  return undefined
}

/** The error to throw when another transaction was in the way. Its cause has the code of Postgres and no SQL. */
export function retryError(error: unknown): StockReservationError | undefined {
  if (isStockReservationError(error)) return error.code === 'STOCK_RESERVATION_RETRY' ? error : undefined
  const code = conflictCode(error)
  return code === undefined ? undefined : new StockReservationError('STOCK_RESERVATION_RETRY', undefined, { cause: { code } })
}

/** Turns the bare codes of Postgres into an error an app can act on. */
export async function orRetry<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    throw retryError(error) ?? error
  }
}

/**
 * Whether another transaction was in the way. Nothing was saved, so run the whole transaction again, from `db.transaction` on:
 * the same transaction would keep seeing the old stock. Postgres can also report this when the transaction commits, and this
 * knows its bare error too.
 */
export function isRetryableStockError(error: unknown): boolean {
  return retryError(error) !== undefined
}
