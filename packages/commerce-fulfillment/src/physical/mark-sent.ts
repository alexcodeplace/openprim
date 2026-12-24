import { asc, eq, inArray } from 'drizzle-orm'
import { lineRefundStates, markFulfilled, order, orderLine, orderStep, type OrderActor, type OrderStatus } from '@openprim/commerce-orders'
import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import { can } from '@openprim/util/actor'
import { fulfillmentLineStepId } from '../line-step.js'
import { ManualShipmentError } from './errors.js'
import { record, text, uuid, uuids } from './input.js'
import { shipment, type FulfillmentDbSchema } from '../schema.js'
import type { Address, Shipment, ShipmentStatus } from '../types.js'

export interface MarkSentInput {
  orderId: string
  /** The lines whose parcels leave now. Without it: everything that is still waiting and was not refunded. */
  lineIds?: readonly string[]
  trackingNumber?: string
  carrierName?: string
}
export interface MarkSentResult {
  /** The parcels that left with this call, for the mail to the buyer. Empty on a second click. */
  sent: Shipment[]
  /** All parcels of this request as they are now, also those that left earlier. */
  shipments: Shipment[]
  /** Whether the order has left and nothing of it is still to be sent. True as well for one that stays `partially_refunded`. */
  everythingSent: boolean
}

type Parcel = typeof shipment.$inferSelect

const WAITING: ReadonlySet<ShipmentStatus> = new Set(['pending', 'labeled'])
/** `failed` is a delivery that failed, so the parcel has left. */
const LEFT: ReadonlySet<ShipmentStatus> = new Set(['in_transit', 'delivered', 'failed', 'picked_up', 'confirmed'])
const PAID: ReadonlySet<OrderStatus> = new Set(['paid', 'partially_refunded', 'fulfilled', 'completed'])

function snapshot(input: MarkSentInput): MarkSentInput {
  const source = record(input, 'input')
  const copy: MarkSentInput = { orderId: uuid(source.orderId, 'orderId') }
  if (source.lineIds !== undefined) copy.lineIds = uuids(source.lineIds, 'lineIds', 256)
  if (source.trackingNumber !== undefined) copy.trackingNumber = text(source.trackingNumber, 'trackingNumber', 256)
  if (source.carrierName !== undefined) copy.carrierName = text(source.carrierName, 'carrierName', 128)
  return copy
}

const view = (row: Parcel): Shipment => ({
  id: row.id, orderId: row.orderId, lineIds: [...row.lineIds], address: row.address as Address, status: row.status,
  carrierKind: row.carrierKind, labelId: row.labelId, trackingNumber: row.trackingNumber, sentAt: row.sentAt,
  createdAt: row.createdAt, updatedAt: row.updatedAt,
})

/** The parcels the request names. Every line it names has to be in one of them, and nothing else may be. */
function named(parcels: Parcel[], own: Parcel[], lineIds: readonly string[]): Parcel[] {
  const chosen = own.filter((parcel) => parcel.lineIds.some((id) => lineIds.includes(id)))
  for (const id of lineIds) {
    if (chosen.some((parcel) => parcel.lineIds.includes(id))) continue
    // Parcels for manual delivery and pickup have their own steps, see `advanceManualShipment`.
    throw new ManualShipmentError(parcels.some((parcel) => parcel.lineIds.includes(id)) ? 'SHIPMENT_CONFLICT' : 'SHIPMENT_NOT_FOUND', 'lineIds')
  }
  if (chosen.some((parcel) => parcel.lineIds.some((id) => !lineIds.includes(id)))) throw new ManualShipmentError('SHIPMENT_INVALID_INPUT', 'lineIds')
  return chosen
}

/**
 * Records that parcels left, for the ones `fulfillOrder` or `createShipment` made. It needs `orders.manage`, or is for the vendor of the lines.
 * With the last parcel a `paid` order becomes `fulfilled`; an order with a refund keeps its status. Repeating it changes nothing.
 */
export async function markSent<S extends FulfillmentDbSchema>(tx: PostgresTransaction<S>, actor: OrderActor, input: MarkSentInput): Promise<MarkSentResult> {
  getTransactionIdentity(tx)
  const { orderId, lineIds, trackingNumber, carrierName } = snapshot(input)
  const { vendorId } = record(actor, 'actor')
  const manages = Array.isArray(actor.capabilities) && can(actor, 'orders.manage')

  // A refund locks the order first too. It either waits for this, or is seen below.
  const [purchase] = await tx.select({ status: order.status, total: order.total, chargeRef: order.chargeRef })
    .from(order).where(eq(order.id, orderId)).for('update')
  const lines = await tx.select({ id: orderLine.id, kind: orderLine.kind, vendorId: orderLine.vendorId })
    .from(orderLine).where(eq(orderLine.orderId, orderId))
  const visible = new Set(lines.filter((line) => manages || (typeof vendorId === 'string' && line.vendorId === vendorId)).map((line) => line.id))
  if (!purchase || visible.size === 0 || lineIds?.some((id) => !visible.has(id))) throw new ManualShipmentError('SHIPMENT_NOT_FOUND')

  const parcels = await tx.select().from(shipment).where(eq(shipment.orderId, orderId)).orderBy(asc(shipment.createdAt), asc(shipment.id)).for('update')
  const own = parcels.filter((parcel) => parcel.handling === 'carrier' && parcel.lineIds.every((id) => visible.has(id)))
  const refunds = await lineRefundStates(tx, orderId)
  // Goods stay here while their refund is under way.
  const held = (parcel: Parcel) => WAITING.has(parcel.status) && parcel.lineIds.every((id) => ['full', 'pending'].includes(refunds.get(id) ?? 'none'))

  const asked = lineIds === undefined ? own : named(parcels, own, lineIds)
  if (asked.length === 0) throw new ManualShipmentError('SHIPMENT_NOT_FOUND')
  if (lineIds !== undefined) {
    if (asked.some(held)) throw new ManualShipmentError('SHIPMENT_NOT_PAID', 'lineIds')
    for (const parcel of asked.filter((item) => !WAITING.has(item.status))) {
      if (trackingNumber !== undefined && parcel.trackingNumber !== trackingNumber) throw new ManualShipmentError('SHIPMENT_CONFLICT', 'trackingNumber')
      if (carrierName !== undefined && parcel.carrierKind !== carrierName) throw new ManualShipmentError('SHIPMENT_CONFLICT', 'carrierName')
    }
  }
  const chosen = asked.filter((parcel) => !held(parcel))
  const waiting = chosen.filter((parcel) => WAITING.has(parcel.status))
  if (waiting.length > 0 && (!PAID.has(purchase.status) || (purchase.total > 0n && !purchase.chargeRef))) throw new ManualShipmentError('SHIPMENT_NOT_PAID')

  const now = new Date()
  const sent = waiting.length === 0 ? [] : await tx.update(shipment).set({
    status: 'in_transit', sentAt: now, updatedAt: now,
    ...(trackingNumber === undefined ? {} : { trackingNumber }),
    ...(carrierName === undefined ? {} : { carrierKind: carrierName }),
  }).where(inArray(shipment.id, waiting.map((parcel) => parcel.id))).returning()
  const current = (parcel: Parcel) => sent.find((item) => item.id === parcel.id) ?? parcel

  const left = new Set(parcels.map(current).filter((parcel) => LEFT.has(parcel.status)).flatMap((parcel) => parcel.lineIds))
  const steps = await tx.select({ stepId: orderStep.stepId }).from(orderStep).where(eq(orderStep.orderId, orderId))
  const delivered = new Set(steps.map((step) => step.stepId))
  const out = (line: (typeof lines)[number]) => line.kind === 'physical' ? left.has(line.id) : delivered.has(fulfillmentLineStepId(line.id))
  // A refund that is under way does not count: when the provider refuses it, the item is owed again. And something has to have
  // left, because an order that was refunded as a whole is not a fulfilled one.
  const everythingSent = lines.some(out) && lines.every((line) => out(line) || refunds.get(line.id) === 'full')
  if (everythingSent && purchase.status === 'paid') await markFulfilled(tx, orderId)

  return { sent: waiting.map(current).map(view), shipments: chosen.map(current).map(view), everythingSent }
}
