import { and, eq } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction, type Querier } from '@openprim/db'
import type { Actor } from '@openprim/commerce-orders'
import {
  advanceManualShipment, getManualShipment, ManualShipmentError, manualShipment,
  manualFulfillmentDbSchema, type ManualFulfillmentDbSchema, type ManualShipment, type ManualShipmentCommand,
} from './manual.js'
import { requireVendorForActor } from './authz.js'
import { VendorNotFoundError } from './errors.js'
import { marketplaceDbSchema, vendor, type MarketplaceDbSchema } from './schema.js'
import { UUID_RE } from './types.js'

export type MarketplaceFulfillmentDbSchema = MarketplaceDbSchema & ManualFulfillmentDbSchema
export const marketplaceFulfillmentDbSchema: MarketplaceFulfillmentDbSchema = { ...marketplaceDbSchema, ...manualFulfillmentDbSchema }
export type VendorShipmentCommand = Exclude<ManualShipmentCommand, { kind: 'confirm-receipt' }>

function ownerActor(actor: Actor): Actor {
  if (!actor || typeof actor.userId !== 'string' || !actor.userId || actor.userId.length > 200) throw new VendorNotFoundError()
  return { userId: actor.userId }
}
async function assertParcel<S extends MarketplaceFulfillmentDbSchema>(q: Querier<S>, vendorId: string, shipmentId: string): Promise<void> {
  if (typeof shipmentId !== 'string' || !UUID_RE.test(shipmentId)) throw new ManualShipmentError('SHIPMENT_NOT_FOUND')
  const [row] = await q.select({ id: manualShipment.shipmentId }).from(manualShipment)
    .where(and(eq(manualShipment.shipmentId, shipmentId), eq(manualShipment.vendorId, vendorId)))
  if (!row) throw new ManualShipmentError('SHIPMENT_NOT_FOUND')
}
/** Seller views never acquire a buyer/admin grant from the caller's other roles. */
export async function getVendorManualShipment<S extends MarketplaceFulfillmentDbSchema>(q: Querier<S>, actor: Actor, shipmentId: string): Promise<ManualShipment> {
  const identity = ownerActor(actor)
  const owner = await requireVendorForActor(q, identity)
  await assertParcel(q, owner.id, shipmentId)
  return getManualShipment(q, { userId: identity.userId, vendorId: owner.id, isAdmin: false }, shipmentId)
}

function commandSnapshot(input: VendorShipmentCommand): VendorShipmentCommand {
  if (!input || typeof input !== 'object') throw new ManualShipmentError('SHIPMENT_INVALID_INPUT', 'command')
  switch (input.kind) {
    case 'dispatch': return { kind: 'dispatch', trackingNumber: input.trackingNumber, carrierName: input.carrierName }
    case 'pickup-collected': return { kind: 'pickup-collected', token: input.token }
    case 'delivery-reported': case 'delivery-failed': case 'pickup-ready': case 'cancel': return { kind: input.kind }
    default: throw new ManualShipmentError('SHIPMENT_FORBIDDEN')
  }
}
/** Existing orders may be fulfilled after suspension; new sale eligibility remains separate. */
export async function advanceVendorManualShipment<S extends MarketplaceFulfillmentDbSchema>(
  tx: PostgresTransaction<S>, actor: Actor,
  input: { shipmentId: string; operationId: string; command: VendorShipmentCommand },
): Promise<ManualShipment> {
  getTransactionIdentity(tx)
  const identity = ownerActor(actor)
  if (!input || typeof input !== 'object') throw new ManualShipmentError('SHIPMENT_INVALID_INPUT', 'input')
  const shipmentId = input.shipmentId, operationId = input.operationId, command = commandSnapshot(input.command)
  const owner = await requireVendorForActor(tx, identity)
  const [locked] = await tx.select({ id: vendor.id }).from(vendor)
    .where(and(eq(vendor.id, owner.id), eq(vendor.ownerUserId, identity.userId!))).for('update')
  if (!locked) throw new VendorNotFoundError()
  await assertParcel(tx, owner.id, shipmentId)
  return advanceManualShipment(tx, { userId: identity.userId, vendorId: owner.id, isAdmin: false }, { shipmentId, operationId, command })
}
