import { sql } from 'drizzle-orm'
import type { PostgresTransaction } from '@openprim/db'
import type { InventorySchema } from '../schema.js'
import type { Movement } from '../types.js'
import { nextCreatedAt } from './post-movement.js'
import { mapMovement, numericValue } from './public-helpers.js'

const REVERSED = ':reversed'
/** A new price for a movement that is saved already: what caused it, and the ID of the movement. */
const PRICE = /:trueup:[^:]+:([^:]+):price$/
/** Costs are saved with six decimals, and amounts with four. */
const CLOSE = 0.0001

type Method = 'fifo' | 'weighted_average'

const qtyOf = (movement: Movement): number => Number(movement.qtyDelta)
const isTransfer = ({ kind }: Movement): boolean => kind === 'transfer_out' || kind === 'transfer_in'

export function reversalKindFor(movement: Movement): Movement['kind'] {
  switch (movement.kind) {
    case 'transfer_out':
      return 'transfer_in'
    case 'transfer_in':
      return 'transfer_out'
    case 'count_variance':
      return 'count_variance'
    default:
      return 'adjust'
  }
}

export const isNewPrice = ({ kind, holderRef }: Movement): boolean => kind === 'adjust' && PRICE.test(holderRef ?? '')

export interface History {
  /** What a reversal took back. */
  readonly original: ReadonlyMap<string, Movement>
  /** Reversals that take goods out as if they had never come in, and the reversals of those. */
  readonly undoing: ReadonlySet<string>
  /** Goods that count as never come in. */
  readonly undone: ReadonlySet<string>
  /** What the movement put into the stock or took out of it, with its new prices. */
  readonly valueOf: (movement: Movement) => number
}

/** Finds out which movements belong together. `rows` are in the order in which they were posted. */
export function readHistory(rows: readonly Movement[]): History {
  const byReference = new Map<string, Movement[]>()
  const changes = new Map<string, number>()
  for (const row of rows) {
    if (row.holderRef === null) continue
    byReference.set(row.holderRef, [...(byReference.get(row.holderRef) ?? []), row])
    const changed = isNewPrice(row) ? PRICE.exec(row.holderRef)?.[1] : undefined
    if (changed) changes.set(changed, (changes.get(changed) ?? 0) + Number(row.cogsAmount ?? 0))
  }
  const valueOf = (row: Movement): number => {
    const change = changes.get(row.id) ?? 0
    return qtyOf(row) > 0 ? qtyOf(row) * Number(row.unitCost ?? 0) - change : Number(row.cogsAmount ?? 0) + change
  }

  const original = new Map<string, Movement>()
  const undoing = new Set<string>()
  const undoneBy = new Map<string, string>()
  for (const row of rows) {
    if (!row.holderRef?.endsWith(REVERSED)) continue
    const found = byReference.get(row.holderRef.slice(0, -REVERSED.length))?.find((each) =>
      each.itemId === row.itemId && each.locationId === row.locationId && reversalKindFor(each) === row.kind && qtyOf(each) === -qtyOf(row))
    if (!found) continue
    original.set(row.id, found)
    if (isTransfer(row) || (qtyOf(found) < 0 && !undoing.has(found.id))) continue
    // Versions up to 0.1.7 took the goods out at another price. Those are goods that went out like any others.
    if (Math.abs(valueOf(row) - valueOf(found)) > CLOSE + Math.abs(qtyOf(row)) * 0.000001) continue
    undoing.add(row.id)
    undoneBy.set(found.id, row.id)
  }

  const undone = new Set<string>()
  for (const { id } of rows) {
    if (undoing.has(id)) continue
    let times = 0
    for (let by = undoneBy.get(id); by !== undefined; by = undoneBy.get(by)) times += 1
    if (times % 2 === 1) undone.add(id)
  }
  return { original, undoing, undone, valueOf }
}

interface Lot {
  readonly id: string
  readonly at: number
  qty: number
  cost: number
}

interface Place {
  /** The oldest first. With the weighted average there is only one. */
  lots: Lot[]
  /** What went out before it was there, at a guessed cost. */
  waiting: { readonly id: string; qty: number; readonly guess: number }[]
  lastCost: number | undefined
}

interface Replay {
  readonly places: ReadonlyMap<string, Place>
  /** What each movement cost in all. */
  readonly costs: ReadonlyMap<string, number>
  /** For each transfer, the movement that sent the goods and the one that took them. */
  readonly transfers: readonly (readonly [sent: string, taken: string])[]
}

/**
 * Posts the movements of an item again, at all its locations and in the same order, but without the ones in `leftOut`. `sentFor` has the costs of
 * transfers from an earlier try: goods can be sent before it is known what they cost.
 */
function replayOnce(
  rows: readonly Movement[], history: History, leftOut: ReadonlySet<string>, method: Method, unknownCost: number, sentFor: ReadonlyMap<string, number>,
): Replay {
  const places = new Map<string, Place>()
  const costs = new Map<string, number>()
  const sent = new Map<string, Movement>()
  const transfers: [string, string][] = []

  for (const row of rows) {
    const qty = qtyOf(row)
    // Also for a location that has nothing left without these goods.
    const place = places.get(row.locationId) ?? { lots: [], waiting: [], lastCost: undefined }
    places.set(row.locationId, place)
    if (qty === 0 || history.undoing.has(row.id) || leftOut.has(row.id)) continue
    const transfer = `${row.transferGroup} ${row.holderRef}`

    if (qty < 0) {
      let left = -qty
      let cost = 0
      for (const lot of place.lots) {
        const taken = Math.min(lot.qty, left)
        lot.qty -= taken
        left -= taken
        cost += taken * lot.cost
      }
      place.lots = place.lots.filter((lot) => lot.qty > 0)
      if (left > 0) {
        const guess = row.pendingCost ? Number(row.unitCost ?? 0) : place.lastCost ?? unknownCost
        place.waiting.push({ id: row.id, qty: left, guess })
        cost += left * guess
      }
      costs.set(row.id, cost)
      if (row.kind === 'transfer_out') sent.set(transfer, row)
      continue
    }

    let unitCost = Number(row.unitCost ?? 0)
    let own: Place['waiting'][number] | undefined
    const source = row.kind === 'transfer_in' ? sent.get(transfer) : history.original.get(row.id)
    const from = source?.id
    const cost = from === undefined ? undefined : costs.get(from)
    if (source && cost !== undefined && row.kind === 'transfer_in') {
      // When the reversal of a transfer sent goods that were missing, their guessed cost was saved for good.
      unitCost = ((source.pendingCost ? undefined : sentFor.get(source.id)) ?? cost) / qty
      transfers.push([source.id, row.id])
    } else if (cost !== undefined) {
      // A sale that was reversed: the goods come back at what they cost, and the ones that never came cancel each other.
      own = place.waiting.find((each) => each.id === from)
      const known = qty - (own?.qty ?? 0)
      unitCost = own && known <= 0 ? own.guess : Math.max(0, (cost - (own ? own.qty * own.guess : 0)) / known)
    }
    costs.set(row.id, unitCost * qty)
    place.lastCost = unitCost

    let left = qty
    for (const each of own ? [own, ...place.waiting.filter((other) => other !== own)] : place.waiting) {
      const covered = Math.min(each.qty, left)
      each.qty -= covered
      left -= covered
      costs.set(each.id, (costs.get(each.id) ?? 0) + covered * (unitCost - each.guess))
    }
    place.waiting = place.waiting.filter((each) => each.qty > 0)
    if (left <= 0) continue

    const [pool] = place.lots
    if (method === 'weighted_average' && pool) {
      pool.cost = (pool.qty * pool.cost + left * unitCost) / (pool.qty + left)
      pool.qty += left
    } else {
      const at = row.occurredAt.getTime()
      const later = place.lots.findIndex((lot) => lot.at > at)
      place.lots.splice(later < 0 ? place.lots.length : later, 0, { id: row.id, at, qty: left, cost: unitCost })
    }
  }
  return { places, costs, transfers }
}

function replay(rows: readonly Movement[], history: History, leftOut: ReadonlySet<string>, method: Method, unknownCost: number): Replay {
  let result = replayOnce(rows, history, leftOut, method, unknownCost, new Map())
  for (let tries = 0; tries < 50; tries += 1) {
    const { costs, transfers } = result
    if (transfers.every(([from, to]) => Math.abs((costs.get(from) ?? 0) - (costs.get(to) ?? 0)) <= CLOSE)) break
    result = replayOnce(rows, history, leftOut, method, unknownCost, costs)
  }
  return result
}

const sum = (amounts: readonly number[]): number => amounts.reduce((total, amount) => total + amount, 0)
const missingAt = (place: Place | undefined): number => sum((place?.waiting ?? []).map(({ qty }) => qty))
const guessedAt = (place: Place | undefined): number => sum((place?.waiting ?? []).map(({ qty, guess }) => qty * guess))
const onHandAt = (place: Place | undefined): number => sum((place?.lots ?? []).map(({ qty }) => qty)) - missingAt(place)

/** Whether the saved stock is what the movements say. Where an earlier version or the app itself wrote something else, nobody can recompute it. */
async function isSaved(tx: PostgresTransaction<InventorySchema>, { tenantId, itemId }: Movement, method: Method, places: ReadonlyMap<string, Place>): Promise<boolean> {
  if (method === 'weighted_average') {
    const positions = await tx.execute(sql`
      SELECT location_id, qty_on_hand, avg_unit_cost
      FROM stock_position
      WHERE tenant_id = ${tenantId}::uuid AND item_id = ${itemId}::uuid
    `)
    const saved = new Map(positions.map((row) => [String(row.location_id), row]))
    return [...places].every(([locationId, place]) => {
      const row = saved.get(locationId)
      const [pool] = place.lots
      return row !== undefined && numericValue(row.qty_on_hand) === onHandAt(place)
        && (!pool || Math.abs(numericValue(row.avg_unit_cost) - pool.cost) <= CLOSE)
    })
  }

  const layers = await tx.execute(sql`
    SELECT layer.location_id, layer.receipt_movement_id, layer.unit_cost, layer.qty_remaining
    FROM stock_cost_layer AS layer
    LEFT JOIN stock_movement AS receipt ON receipt.id = layer.receipt_movement_id
    WHERE layer.tenant_id = ${tenantId}::uuid AND layer.item_id = ${itemId}::uuid AND layer.qty_remaining > 0
    ORDER BY layer.created_at ASC, receipt.created_at ASC, layer.id ASC
  `)
  return [...places].every(([locationId, place]) => {
    const saved = layers.filter((layer) => String(layer.location_id) === locationId)
      .map((layer) => ({ id: String(layer.receipt_movement_id), cost: numericValue(layer.unit_cost), qty: numericValue(layer.qty_remaining) }))
    // Versions up to 0.1.7 kept goods in the oldest layers that were gone.
    let gone = sum(saved.map(({ qty }) => qty)) - Math.max(0, onHandAt(place))
    for (const layer of saved) {
      const taken = Math.min(layer.qty, Math.max(0, gone))
      layer.qty -= taken
      gone -= taken
    }
    const there = saved.filter(({ qty }) => qty > 0)
    return there.length === place.lots.length && there.every(({ id, cost, qty }) =>
      place.lots.some((lot) => lot.id === id && lot.qty === qty && Math.abs(lot.cost - cost) <= CLOSE))
  })
}

async function saveStock(tx: PostgresTransaction<InventorySchema>, { tenantId, itemId }: Movement, method: Method, places: ReadonlyMap<string, Place>): Promise<void> {
  if (method === 'weighted_average') {
    for (const [locationId, place] of places) {
      const missing = missingAt(place)
      await tx.execute(sql`
        UPDATE stock_position
        SET qty_on_hand = ${onHandAt(place)},
            avg_unit_cost = ${place.lots[0]?.cost ?? (missing > 0 ? guessedAt(place) / missing : 0)},
            updated_at = now()
        WHERE tenant_id = ${tenantId}::uuid AND item_id = ${itemId}::uuid AND location_id = ${locationId}::uuid
      `)
    }
    return
  }

  await tx.execute(sql`
    UPDATE stock_cost_layer
    SET qty_remaining = 0
    WHERE tenant_id = ${tenantId}::uuid AND item_id = ${itemId}::uuid AND qty_remaining <> 0
  `)
  for (const { id, qty, cost } of [...places.values()].flatMap(({ lots }) => lots)) {
    await tx.execute(sql`
      UPDATE stock_cost_layer
      SET qty_remaining = ${qty}, unit_cost = ${cost}
      WHERE tenant_id = ${tenantId}::uuid AND item_id = ${itemId}::uuid AND receipt_movement_id = ${id}::uuid
    `)
  }
}

/**
 * Reverses goods that came in, but not with a transfer, as if they had never come: they go out at the price at which they came in, and whatever
 * went out since then gets the cost that it has without them, also at other locations. The same call for such a reversal brings the goods back.
 *
 * Null when `target` is something else, or when the new costs can't be worked out, such as when the saved stock isn't what the movements say. Lock all positions of the item before.
 */
export async function undo(
  tx: PostgresTransaction<InventorySchema>,
  target: Movement,
  holderRef: string,
  occurredAt: Date,
): Promise<Movement | null> {
  if (isTransfer(target)) return null
  const { tenantId, itemId, locationId } = target
  const kind = reversalKindFor(target)
  const [item] = await tx.execute(sql`SELECT method FROM stock_item WHERE tenant_id = ${tenantId}::uuid AND id = ${itemId}::uuid`)
  const [taken] = await tx.execute(sql`
    SELECT 1 FROM stock_movement WHERE tenant_id = ${tenantId}::uuid AND holder_ref = ${holderRef} AND kind = ${kind}
  `)
  if (!item || taken) return null
  const method: Method = item.method === 'fifo' ? 'fifo' : 'weighted_average'

  // Versions up to 0.1.7 saved the same `created_at` for everything in a transaction.
  const rows = (await tx.execute(sql`
    SELECT *
    FROM stock_movement
    WHERE tenant_id = ${tenantId}::uuid AND item_id = ${itemId}::uuid
    ORDER BY created_at ASC, occurred_at ASC,
             CASE WHEN pending_cost THEN 0 WHEN kind = 'transfer_in' THEN 3 WHEN qty_delta > 0 THEN 1 ELSE 2 END ASC, id ASC
  `)).map(mapMovement)
  const history = readHistory(rows)
  if (qtyOf(target) < 0 && !history.undoing.has(target.id)) return null

  let cameIn = target
  while (history.undoing.has(cameIn.id)) cameIn = history.original.get(cameIn.id) as Movement
  const leftOut = new Set(history.undone)
  if (!leftOut.delete(cameIn.id)) leftOut.add(cameIn.id)

  const unknownCost = Number(cameIn.unitCost ?? 0)
  const before = replay(rows, history, history.undone, method, unknownCost)
  if (!(await isSaved(tx, target, method, before.places))) return null
  const after = replay(rows, history, leftOut, method, unknownCost)
  const change = (id: string): number => (after.costs.get(id) ?? 0) - (before.costs.get(id) ?? 0)
  // What leaves one location has to arrive at the other.
  if (after.transfers.some(([from, to]) => Math.abs(change(from) - change(to)) > CLOSE)) return null

  const qtyDelta = -qtyOf(target)
  const value = history.valueOf(target)
  const [here, then] = [before.places.get(locationId), after.places.get(locationId)]
  // Goods that are missing now wait for the next ones, like a sale of more than there is.
  const missing = qtyDelta < 0 ? missingAt(then) - missingAt(here) : 0
  const unitCost = missing > 0 ? Math.max(0, (guessedAt(then) - guessedAt(here)) / missing) : value / Math.abs(qtyDelta)
  const [saved] = await tx.execute(sql`
    INSERT INTO stock_movement (
      id, tenant_id, item_id, location_id, kind, qty_delta, unit_cost, cogs_amount, pending_cost, holder_ref, transfer_group, occurred_at, created_at
    )
    VALUES (
      ${crypto.randomUUID()}::uuid, ${tenantId}::uuid, ${itemId}::uuid, ${locationId}::uuid, ${kind}, ${qtyDelta}, ${unitCost},
      ${qtyDelta < 0 ? value : null}, ${missing > 0}, ${holderRef}, null, ${occurredAt.toISOString()}::timestamptz, ${nextCreatedAt(target)}
    )
    RETURNING *
  `)
  if (!saved) throw new Error('inventory: the reversal was not saved')
  const reversal = mapMovement(saved)

  const correct = (movement: Movement, cost: number, end: string) => tx.execute(sql`
    INSERT INTO stock_movement (
      id, tenant_id, item_id, location_id, kind, qty_delta, unit_cost, cogs_amount, pending_cost, holder_ref, transfer_group, occurred_at, created_at
    )
    VALUES (
      ${crypto.randomUUID()}::uuid, ${tenantId}::uuid, ${itemId}::uuid, ${movement.locationId}::uuid, 'adjust', 0, null,
      ${cost}, false, ${`${movement.holderRef ?? movement.id}:trueup:${reversal.id}:${movement.id}:${end}`}, null,
      ${occurredAt.toISOString()}::timestamptz, ${nextCreatedAt(movement)}
    )
  `)
  for (const row of rows) {
    if (!before.costs.has(row.id) || !after.costs.has(row.id) || Math.abs(change(row.id)) < CLOSE / 2) continue
    await correct(row, qtyOf(row) < 0 ? change(row.id) : -change(row.id), 'price')
  }
  // The goods are back, so the reversal that took them out waits for nothing any more.
  if (target.pendingCost) await correct(target, 0, `q:${-qtyOf(target)}`)

  await saveStock(tx, target, method, after.places)
  return reversal
}
