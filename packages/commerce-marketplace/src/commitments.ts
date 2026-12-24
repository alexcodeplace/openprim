import { and, eq, isNull, sql } from 'drizzle-orm'
import { getTransactionIdentity, isTransactionCapabilityError, type PostgresTransaction, type Querier } from '@openprim/db'
import { isInventoryItemNotFoundError, isInventoryValidationError, isOversoldError, isStockReservationError, StockReservationError,
  stockReservation, type InventorySchema } from '@openprim/commerce-inventory'
import { applyConsumption, applyRelease, lockReservation, reservationView, retryError, type LockedReservation,
  type StockReservation, type StockReservationTarget } from '@openprim/commerce-inventory/holds'

export { isStockReservationError, StockReservationError, type StockReservationErrorCode } from '@openprim/commerce-inventory'
export type { StockReservation, StockReservationTarget } from '@openprim/commerce-inventory/holds'

export type StockCommitmentState = 'draft' | 'committed' | 'paid' | 'cancelled' | 'unknown'
export interface StockCommitmentFacts extends StockReservationTarget {
  variantId: string
  qty: number
  state: StockCommitmentState
}
/** Locks the authoritative source in this transaction. No provider I/O or client-supplied payment verdict. */
export interface StockCommitmentReader<S extends InventorySchema> {
  readCommitment(tx: PostgresTransaction<S>, target: StockReservationTarget): Promise<StockCommitmentFacts | null>
}

function uuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(value)) throw new StockReservationError('STOCK_RESERVATION_INVALID_INPUT', field)
  return value.toLowerCase()
}
function copyTarget(value: StockReservationTarget): StockReservationTarget {
  if (!value || typeof value !== 'object') throw new StockReservationError('STOCK_RESERVATION_INVALID_INPUT', 'target')
  const reservationId = uuid(value.reservationId, 'reservationId'), holderRef = value.holderRef
  if (typeof holderRef !== 'string' || !holderRef.length || holderRef.length > 200 || holderRef.trim() !== holderRef
    || /[\x00-\x1f\x7f\ud800-\udfff]/u.test(holderRef)) throw new StockReservationError('STOCK_RESERVATION_INVALID_INPUT', 'holderRef')
  return { reservationId, holderRef }
}
async function safely<T>(work: () => Promise<T>): Promise<T> {
  try { return await work() }
  catch (error) {
    if (isStockReservationError(error) || isTransactionCapabilityError(error) || isInventoryItemNotFoundError(error)
      || isInventoryValidationError(error) || isOversoldError(error)) throw error
    throw retryError(error) ?? new StockReservationError('STOCK_RESERVATION_INTEGRITY')
  }
}
async function clock<S extends InventorySchema>(q: Querier<S>): Promise<Date> {
  const result: unknown = await q.execute(sql`SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::text AS now`)
  const rows = Array.isArray(result) ? result : (result as { rows?: unknown[] })?.rows
  const raw = rows?.[0] as { now?: unknown } | undefined
  if (typeof raw?.now !== 'string' || !/^-?\d{1,16}$/.test(raw.now)) throw new StockReservationError('STOCK_RESERVATION_INTEGRITY')
  const millis = Number(raw.now), now = new Date(millis)
  if (!Number.isSafeInteger(millis) || !Number.isFinite(now.getTime())) throw new StockReservationError('STOCK_RESERVATION_INTEGRITY')
  return now
}
async function context<S extends InventorySchema>(tx: PostgresTransaction<S>, source: StockCommitmentReader<S>, target: StockReservationTarget): Promise<{ facts: StockCommitmentFacts; locked: LockedReservation; now: Date }> {
  if (!source || typeof source.readCommitment !== 'function') throw new StockReservationError('STOCK_RESERVATION_INVALID_INPUT', 'source')
  const result = await source.readCommitment(tx, { ...target })
  if (result === null) throw new StockReservationError('STOCK_RESERVATION_NOT_FOUND')
  let facts: StockCommitmentFacts
  try {
    const identity = copyTarget(result)
    const variantId = uuid(result.variantId, 'variantId'), qty = result.qty, state = result.state
    if (!Number.isSafeInteger(qty) || qty < 1 || qty > 2147483647 || !['draft', 'committed', 'paid', 'cancelled', 'unknown'].includes(state)) throw new StockReservationError('STOCK_RESERVATION_INTEGRITY')
    facts = { ...identity, variantId, qty, state }
  } catch { throw new StockReservationError('STOCK_RESERVATION_INTEGRITY') }
  if (facts.reservationId !== target.reservationId || facts.holderRef !== target.holderRef) throw new StockReservationError('STOCK_RESERVATION_NOT_FOUND')
  const locked = await lockReservation(tx, target.reservationId, target.holderRef)
  if (!locked) throw new StockReservationError('STOCK_RESERVATION_NOT_FOUND')
  if (facts.variantId !== locked.row.variantId || facts.qty !== locked.row.qty) throw new StockReservationError('STOCK_RESERVATION_CONFLICT')
  return { facts, locked, now: await clock(tx) }
}

/** A holder-scoped data read; the host derives holder identity from its authenticated checkout. */
export async function getStockReservation<S extends InventorySchema>(q: Querier<S>, input: StockReservationTarget): Promise<StockReservation | null> {
  const target = copyTarget(input)
  return safely(async () => {
    const [row] = await q.select().from(stockReservation).where(and(eq(stockReservation.id, target.reservationId), eq(stockReservation.holderRef, target.holderRef))).limit(1)
    return row ? reservationView(row) : null
  })
}
/** Called atomically with source payment commitment, before any external provider call. */
export async function commitStockReservation<S extends InventorySchema>(tx: PostgresTransaction<S>, source: StockCommitmentReader<S>, input: StockReservationTarget): Promise<StockReservation> {
  getTransactionIdentity(tx)
  const target = copyTarget(input)
  return safely(() => tx.transaction(async scoped => {
    const { facts, locked, now } = await context(scoped, source, target)
    const row = locked.row
    if (row.committedAt !== null) {
      if (row.releasedAt !== null || !['committed', 'unknown', 'paid'].includes(facts.state)
        || (row.consumedAt !== null && facts.state !== 'paid')) throw new StockReservationError('STOCK_RESERVATION_INVALID_STATE')
      return reservationView(row)
    }
    if (facts.state !== 'committed' || row.consumedAt !== null || row.releasedAt !== null || row.expiresAt <= now) throw new StockReservationError('STOCK_RESERVATION_INVALID_STATE')
    const [committed] = await scoped.update(stockReservation).set({ committedAt: now }).where(and(
      eq(stockReservation.id, target.reservationId), eq(stockReservation.holderRef, target.holderRef),
      isNull(stockReservation.committedAt), isNull(stockReservation.consumedAt), isNull(stockReservation.releasedAt),
    )).returning()
    if (!committed || committed.id !== row.id || committed.variantId !== row.variantId || committed.holderRef !== row.holderRef
      || committed.qty !== row.qty || committed.expiresAt.getTime() !== row.expiresAt.getTime()
      || committed.committedAt?.getTime() !== now.getTime() || committed.consumedAt !== null || committed.releasedAt !== null) {
      throw new StockReservationError('STOCK_RESERVATION_INTEGRITY')
    }
    return reservationView(committed)
  }))
}
/** Only actual source resolution authorizes consumption or release of a protected stock promise. */
export async function reconcileStockReservation<S extends InventorySchema>(tx: PostgresTransaction<S>, source: StockCommitmentReader<S>, input: StockReservationTarget): Promise<StockReservation> {
  getTransactionIdentity(tx)
  const target = copyTarget(input)
  return safely(() => tx.transaction(async scoped => {
    const { facts, locked, now } = await context(scoped, source, target)
    const row = locked.row
    if (row.releasedAt !== null) {
      if (facts.state !== 'cancelled' && !(facts.state === 'draft' && row.committedAt === null)) throw new StockReservationError('STOCK_RESERVATION_INVALID_STATE')
      return reservationView(row)
    }
    if (row.consumedAt !== null) {
      if (facts.state !== 'paid' || row.committedAt === null) throw new StockReservationError('STOCK_RESERVATION_INVALID_STATE')
      return reservationView(row)
    }
    switch (facts.state) {
      case 'paid':
        if (row.committedAt === null) throw new StockReservationError('STOCK_RESERVATION_INVALID_STATE')
        return reservationView((await applyConsumption(scoped, locked)).row)
      case 'cancelled':
        return reservationView(await applyRelease(scoped, locked))
      case 'draft':
        if (row.committedAt !== null) throw new StockReservationError('STOCK_RESERVATION_INVALID_STATE')
        return reservationView(row.expiresAt <= now ? await applyRelease(scoped, locked) : row)
      case 'committed':
      case 'unknown':
        if (row.committedAt === null) throw new StockReservationError('STOCK_RESERVATION_INVALID_STATE')
        return reservationView(row)
    }
  }))
}
