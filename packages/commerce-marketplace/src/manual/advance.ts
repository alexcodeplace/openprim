import { and, eq, sql } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import { sha256 } from '@openprim/util/crypto'
import { verifyToken } from '@openprim/util/tokens'
import { shipment, type ShipmentStatus } from '@openprim/commerce-fulfillment'
import { canManage, databaseNow, isBuyer, loadManual, manualView, type ManualRow } from './access.js'
import { ManualShipmentError, manualResult } from './errors.js'
import { manualShipment, manualShipmentEvent, type ManualFulfillmentDbSchema } from './schema.js'
import { actorKey, operation, PROOF, snapshotActor, snapshotCommand, type ActorSnapshot } from './validate.js'
import type { ManualShipment, ManualShipmentCommand, ShipmentRequester } from './types.js'

function authorize(row: ManualRow, actor: ActorSnapshot, command: ManualShipmentCommand): void {
  const allowed = command.kind === 'confirm-receipt' ? isBuyer(row, actor) : canManage(row, actor)
  if (!allowed) throw new ManualShipmentError('SHIPMENT_FORBIDDEN')
}
function nextState(row: ManualRow, command: ManualShipmentCommand): ShipmentStatus {
  const current = row.parcel.status
  if (command.kind === 'cancel' && (current === 'pending' || current === 'pickup_ready')) return 'cancelled'
  if (row.parcel.handling === 'pickup') {
    if (command.kind === 'pickup-ready' && current === 'pending') return 'pickup_ready'
    if (command.kind === 'pickup-collected' && current === 'pickup_ready') return 'picked_up'
  } else if (row.parcel.handling === 'manual') {
    if (command.kind === 'dispatch' && (current === 'pending' || current === 'failed')) return 'in_transit'
    if (command.kind === 'delivery-failed' && current === 'in_transit') return 'failed'
    if (command.kind === 'delivery-reported' && (current === 'in_transit' || current === 'failed')) return 'delivered'
    if (command.kind === 'confirm-receipt' && current === 'delivered') return 'confirmed'
  }
  throw new ManualShipmentError('SHIPMENT_INVALID_STATE')
}
async function eventCommand(command: ManualShipmentCommand): Promise<Record<string, string>> {
  if (command.kind !== 'pickup-collected') {
    const saved: Record<string, string> = { kind: command.kind }
    if (command.kind === 'dispatch') {
      if (command.trackingNumber !== undefined) saved.trackingNumber = command.trackingNumber
      if (command.carrierName !== undefined) saved.carrierName = command.carrierName
    }
    return saved
  }
  if (!PROOF.test(command.token)) throw new ManualShipmentError('PICKUP_PROOF_INVALID')
  return { kind: command.kind, proofHash: await sha256(command.token) }
}
/** Every write is authorized before effects and replay compares the actor and complete command. */
export async function advanceManualShipment<S extends ManualFulfillmentDbSchema>(
  tx: PostgresTransaction<S>, actor: ShipmentRequester,
  input: { shipmentId: string; operationId: string; command: ManualShipmentCommand },
): Promise<ManualShipment> {
  return manualResult(async () => {
    getTransactionIdentity(tx)
    const identity = snapshotActor(actor)
    if (!input || typeof input !== 'object') throw new ManualShipmentError('SHIPMENT_INVALID_INPUT', 'input')
    const shipmentId = input.shipmentId, operationId = operation(input.operationId), command = snapshotCommand(input.command)
    if (operationId === 'created') throw new ManualShipmentError('SHIPMENT_INVALID_INPUT', 'operationId')
    const row = await loadManual(tx, identity, shipmentId, true)
    // Validate the persisted context before authorizing mutations, not only when returning it.
    manualView(row)
    authorize(row, identity, command)
    const savedCommand = await eventCommand(command)
    const [existing] = await tx.select({ actorKey: manualShipmentEvent.actorKey,
      same: sql<boolean>`${manualShipmentEvent.command} = ${JSON.stringify(savedCommand)}::jsonb` })
      .from(manualShipmentEvent).where(and(eq(manualShipmentEvent.shipmentId, row.parcel.id), eq(manualShipmentEvent.operationId, operationId)))
    if (existing) {
      if (existing.actorKey !== actorKey(identity) || !existing.same) throw new ManualShipmentError('SHIPMENT_CONFLICT')
      return manualView(row)
    }
    const status = nextState(row, command)
    if (['dispatch', 'pickup-ready', 'pickup-collected'].includes(command.kind)
      && (!['paid', 'fulfilled', 'completed'].includes(row.purchase.status) || (row.purchase.total > 0n && !row.purchase.chargeRef))) {
      throw new ManualShipmentError('SHIPMENT_NOT_PAID')
    }
    const now = await databaseNow(tx)
    if (command.kind === 'pickup-collected') {
      const proof = row.context.pickupProofHash, expires = row.context.pickupProofExpiresAt
      if (!proof || !expires || !Number.isFinite(expires.getTime()) || expires <= now || !(await verifyToken(command.token, proof))) {
        throw new ManualShipmentError('PICKUP_PROOF_INVALID')
      }
    }
    const patch: Partial<typeof shipment.$inferInsert> = { status, updatedAt: now }
    if (status === 'in_transit' || status === 'picked_up') patch.sentAt = row.parcel.sentAt ?? now
    if (command.kind === 'dispatch') {
      if (command.trackingNumber !== undefined) patch.trackingNumber = command.trackingNumber
      if (command.carrierName !== undefined) patch.carrierKind = command.carrierName
    }
    const [changed] = await tx.update(shipment).set(patch).where(and(eq(shipment.id, row.parcel.id), eq(shipment.status, row.parcel.status), eq(shipment.handling, row.parcel.handling))).returning()
    if (!changed) throw new ManualShipmentError('SHIPMENT_INTEGRITY')
    const confirmed = status === 'confirmed' || status === 'picked_up'
    if (confirmed || status === 'cancelled') {
      const [context] = await tx.update(manualShipment).set({
        ...(confirmed ? { confirmedAt: row.context.confirmedAt ?? now } : {}),
        pickupProofHash: null, pickupProofExpiresAt: null,
      }).where(eq(manualShipment.shipmentId, row.parcel.id)).returning()
      if (!context) throw new ManualShipmentError('SHIPMENT_INTEGRITY')
      row.context = context
    }
    await tx.insert(manualShipmentEvent).values({ shipmentId: row.parcel.id, operationId,
      actorKey: actorKey(identity), command: savedCommand, fromStatus: row.parcel.status, toStatus: status, createdAt: now })
    row.parcel = changed
    return manualView(row)
  })
}
