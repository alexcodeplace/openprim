import { and, eq, inArray, or, sql, type SQL } from 'drizzle-orm'
import type { PostgresTransaction, Querier } from '@openprim/db'
import { order, orderLine } from '@openprim/commerce-orders'
import { shipment } from '@openprim/commerce-fulfillment'
import { ManualShipmentError, manualResult } from './errors.js'
import { manualShipment, type ManualFulfillmentDbSchema } from './schema.js'
import type { ManualShipment, ShipmentRequester } from './types.js'
import { UUID, snapshotActor, snapshotCreate, type ActorSnapshot } from './validate.js'

export interface ManualRow {
  parcel: typeof shipment.$inferSelect
  context: typeof manualShipment.$inferSelect
  purchase: typeof order.$inferSelect
}
function visibility(actor: ActorSnapshot): SQL {
  if (actor.isAdmin) return sql`true`
  const predicates: SQL[] = []
  if (actor.userId && UUID.test(actor.userId)) predicates.push(eq(order.buyerUserId, actor.userId.toLowerCase()))
  if (actor.guestEmail) predicates.push(sql`lower(${order.buyerGuestEmail}) = ${actor.guestEmail}`)
  if (actor.vendorId) predicates.push(eq(manualShipment.vendorId, actor.vendorId))
  return predicates.length ? or(...predicates)! : sql`false`
}
export function isBuyer(row: ManualRow, actor: ActorSnapshot): boolean {
  return (actor.userId !== undefined && row.purchase.buyerUserId !== null && actor.userId.toLowerCase() === row.purchase.buyerUserId)
    || (actor.guestEmail !== undefined && row.purchase.buyerGuestEmail !== null && actor.guestEmail === row.purchase.buyerGuestEmail.toLowerCase())
}
export function canManage(row: ManualRow, actor: ActorSnapshot): boolean {
  return actor.isAdmin || (actor.vendorId !== undefined && actor.vendorId === row.context.vendorId)
}
async function queryRow<S extends ManualFulfillmentDbSchema>(q: Querier<S>, actor: ActorSnapshot, id: string, lock: boolean): Promise<ManualRow> {
  const query = q.select({ parcel: shipment, context: manualShipment, purchase: order })
    .from(shipment).innerJoin(manualShipment, and(eq(manualShipment.shipmentId, shipment.id), eq(manualShipment.orderId, shipment.orderId)))
    .innerJoin(order, eq(order.id, shipment.orderId))
    .where(and(eq(shipment.id, id), inArray(shipment.handling, ['manual', 'pickup']), visibility(actor)))
  const [row] = await (lock ? query.for('update', { of: [shipment, manualShipment] }) : query)
  if (!row) throw new ManualShipmentError('SHIPMENT_NOT_FOUND')
  return row
}
async function assertAssociation<S extends ManualFulfillmentDbSchema>(q: Querier<S>, row: ManualRow): Promise<void> {
  const ids = row.parcel.lineIds
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 128 || ids.some(id => typeof id !== 'string' || !UUID.test(id)) || new Set(ids).size !== ids.length) {
    throw new ManualShipmentError('SHIPMENT_INTEGRITY')
  }
  const lines = await q.select({ id: orderLine.id, kind: orderLine.kind, vendorId: orderLine.vendorId }).from(orderLine)
    .where(and(eq(orderLine.orderId, row.purchase.id), inArray(orderLine.id, ids)))
  if (lines.length !== ids.length || lines.some(line => line.kind !== 'physical' || line.vendorId !== row.context.vendorId)) {
    throw new ManualShipmentError('SHIPMENT_INTEGRITY')
  }
}
export async function loadManual<S extends ManualFulfillmentDbSchema>(q: Querier<S>, actor: ActorSnapshot, id: string, lock: boolean): Promise<ManualRow> {
  if (typeof id !== 'string' || !UUID.test(id)) throw new ManualShipmentError('SHIPMENT_NOT_FOUND')
  const initial = await queryRow(q, actor, id.toLowerCase(), false)
  if (lock) {
    // All manual mutations take the order lock before any shipment/context locks.
    const [lockedOrder] = await q.select({ id: order.id }).from(order).where(eq(order.id, initial.purchase.id)).for('update')
    if (!lockedOrder) throw new ManualShipmentError('SHIPMENT_NOT_FOUND')
  }
  const row = lock ? await queryRow(q, actor, id.toLowerCase(), true) : initial
  await assertAssociation(q, row)
  return row
}
export function manualView(row: ManualRow): ManualShipment {
  let original
  try { original = snapshotCreate(row.context.originalRequest) }
  catch { throw new ManualShipmentError('SHIPMENT_INTEGRITY') }
  if (original.orderId !== row.purchase.id || original.operationId !== row.context.operationId
    || original.method !== (row.parcel.handling === 'pickup' ? 'pickup' : 'delivery')
    || JSON.stringify([...row.parcel.lineIds].sort()) !== JSON.stringify(original.lineIds)
    || (original.pickupLocationId ?? null) !== row.context.pickupLocationId) throw new ManualShipmentError('SHIPMENT_INTEGRITY')
  return {
    shipment: { id: row.parcel.id, orderId: row.parcel.orderId, lineIds: [...row.parcel.lineIds],
      address: original.address, status: row.parcel.status, carrierKind: row.parcel.carrierKind,
      labelId: row.parcel.labelId, trackingNumber: row.parcel.trackingNumber, sentAt: row.parcel.sentAt,
      createdAt: row.parcel.createdAt, updatedAt: row.parcel.updatedAt },
    method: original.method, vendorId: row.context.vendorId,
    pickupLocationId: row.context.pickupLocationId, confirmedAt: row.context.confirmedAt,
  }
}
export async function databaseNow<S extends ManualFulfillmentDbSchema>(tx: PostgresTransaction<S>): Promise<Date> {
  const [row] = await tx.execute<{ at: Date | string }>(sql`SELECT clock_timestamp() AS at`)
  const now = row?.at instanceof Date ? row.at : new Date(String(row?.at))
  if (!Number.isFinite(now.getTime())) throw new ManualShipmentError('SHIPMENT_INTEGRITY')
  return now
}
/** For the buyer, for `orders.manage`, and for `vendorId`, which you have checked. The calls of `/fulfillment` find a seller by the signed-in user. */
export async function getManualShipment<S extends ManualFulfillmentDbSchema>(q: Querier<S>, actor: ShipmentRequester, shipmentId: string): Promise<ManualShipment> {
  return manualResult(async () => manualView(await loadManual(q, snapshotActor(actor), shipmentId, false)))
}
