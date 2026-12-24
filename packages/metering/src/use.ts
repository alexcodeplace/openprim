import type { Schema } from '@openprim/db'
import { commit, type CommitDeps } from './commit.js'
import {
  IdempotencyConflictError,
  isIdempotencyConflictError,
  isMeteringError,
  isMeteringValidationError,
  isQuotaExhaustedError,
  isReservationConflictError,
  isReservationExpiredError,
  MeteringStorageError,
  MeteringValidationError,
  ReservationConflictError,
} from './errors.js'
import { findByIdempotencyKey } from './internal/idempotency.js'
import { release } from './release.js'
import { assertInput, reserveOnce, type ReserveDeps } from './reserve.js'
import type { CommitResult, Reservation, UseInput } from './types.js'

export type UseDeps<S extends Schema = Record<string, never>> = ReserveDeps<S> & CommitDeps<S>

const FIVE_MINUTES = 5 * 60_000

export async function use<S extends Schema = Record<string, never>>(
  deps: UseDeps<S>,
  { account, tenantId = account, meter, units, idempotencyKey, maxMs = FIVE_MINUTES }: UseInput,
  work: () => Promise<bigint | void>,
): Promise<CommitResult> {
  if (!Number.isSafeInteger(maxMs) || maxMs <= 0) throw new MeteringValidationError('maxMs', 'must be a positive integer')
  const now = deps.clock?.() ?? new Date()
  const request = { subject: { tenantId, account }, meter, units, idempotencyKey, expiresAt: new Date(now.getTime() + maxMs) }
  assertInput(request)

  const held = await hold(deps, request, now)
  if (held.status === 'committed') {
    const committedUnits = held.committedUnits ?? 0n
    return { reservation: held, committedUnits, releasedUnits: units > committedUnits ? units - committedUnits : 0n }
  }

  let used: bigint
  try {
    const result = await work()
    used = typeof result === 'bigint' ? result : units
  } catch (error) {
    // Best effort: without it the units stay held until the next try after `maxMs`, or until `expireStale`.
    await release(deps, held.id).catch(() => {})
    throw error
  }
  try {
    return await count(deps, held.id, units, used)
  } catch (error) {
    if (!isReservationExpiredError(error) && !isReservationConflictError(error)) throw error
    // The work outlived its hold. It's done all the same, so it counts, unless another try has counted it or is running now.
    const end = deps.clock?.() ?? new Date()
    const again = await hold(deps, { ...request, expiresAt: new Date(end.getTime() + maxMs) }, end)
    if (again.status === 'committed') throw error
    return await count(deps, again.id, units, used)
  }
}

/** Work that is done always counts: up to the limit when it took more than the plan has left, and as what was held when its number is invalid. */
async function count<S extends Schema>(deps: UseDeps<S>, id: string, units: bigint, used: bigint): Promise<CommitResult> {
  try {
    return await commit(deps, id, used)
  } catch (error) {
    if (isQuotaExhaustedError(error)) await count(deps, id, units, units + (error.capacityRemaining ?? 0n))
    else if (isMeteringValidationError(error) && used !== units) await count(deps, id, units, units)
    throw error
  }
}

type Request = Parameters<typeof assertInput>[0]

/** A reservation that belongs to this call alone, or the one of an earlier call that has done the work. */
async function hold<S extends Schema>(deps: UseDeps<S>, request: Request, now: Date): Promise<Reservation> {
  const { subject, meter, units } = request
  // A try that failed keeps its row, so the next one needs a key of its own.
  for (let attempt = 1; ;) {
    const idempotencyKey = attempt === 1 ? request.idempotencyKey : `${request.idempotencyKey} (try ${attempt})`
    const before = await find(deps, subject.tenantId, idempotencyKey)
    if (!before) {
      const made = await reserveOnce(deps, { ...request, idempotencyKey }).catch((error: unknown) => {
        if (isIdempotencyConflictError(error)) return undefined
        throw error
      })
      if (made?.created) return made.reservation
      continue // another call was faster, so look at what it does with this key
    }
    if (before.status === 'released' || before.status === 'expired') {
      attempt += 1
      continue
    }
    if (before.subject.account !== subject.account || before.meter !== meter || before.reservedUnits !== units) {
      throw new IdempotencyConflictError({ tenantId: subject.tenantId, idempotencyKey: request.idempotencyKey })
    }
    if (before.status === 'committed') return before
    if (before.expiresAt > now) throw new ReservationConflictError({ reservationId: before.id, detail: 'this work is being done right now' })
    await release(deps, before.id) // that call never came to an end
  }
}

async function find<S extends Schema>(deps: UseDeps<S>, tenantId: string, key: string): Promise<Reservation | undefined> {
  try {
    const found = await deps.db.transaction((tx) => findByIdempotencyKey(tx, tenantId, key))
    if (!found) return undefined
    const { fingerprint: _fingerprint, ...reservation } = found
    return reservation
  } catch (error) {
    if (isMeteringError(error)) throw error
    throw new MeteringStorageError('use', error)
  }
}
