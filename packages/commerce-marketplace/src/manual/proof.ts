import { and, eq } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import { sha256 } from '@openprim/util/crypto'
import { generateOpaqueToken } from '@openprim/util/tokens'
import { databaseNow, isBuyer, loadManual, manualView } from './access.js'
import { ManualShipmentError, manualResult } from './errors.js'
import { manualShipment, type ManualFulfillmentDbSchema } from './schema.js'
import { requireInput, snapshotActor } from './validate.js'
import type { ShipmentRequester } from './types.js'

/** A buyer-held proof, not seller-authored evidence. Rotation invalidates every prior token. */
export async function issuePickupProof<S extends ManualFulfillmentDbSchema>(
  tx: PostgresTransaction<S>, buyer: ShipmentRequester,
  input: { shipmentId: string; ttlSeconds: number },
): Promise<{ token: string; expiresAt: Date }> {
  return manualResult(async () => {
    getTransactionIdentity(tx)
    const actor = snapshotActor(buyer)
    requireInput(input !== null && typeof input === 'object', 'input')
    const shipmentId = input.shipmentId, ttlSeconds = input.ttlSeconds
    requireInput(Number.isInteger(ttlSeconds) && ttlSeconds > 0 && ttlSeconds <= 604800, 'ttlSeconds')
    const row = await loadManual(tx, actor, shipmentId, true)
    manualView(row)
    if (!isBuyer(row, actor)) throw new ManualShipmentError('SHIPMENT_FORBIDDEN')
    if (row.parcel.handling !== 'pickup' || row.parcel.status !== 'pickup_ready') throw new ManualShipmentError('SHIPMENT_INVALID_STATE')
    const now = await databaseNow(tx)
    const token = generateOpaqueToken(32), digest = await sha256(token)
    const expiresAt = new Date(now.getTime() + ttlSeconds * 1000)
    const [updated] = await tx.update(manualShipment).set({ pickupProofHash: digest, pickupProofExpiresAt: expiresAt })
      .where(and(eq(manualShipment.shipmentId, row.parcel.id), eq(manualShipment.orderId, row.purchase.id))).returning({ id: manualShipment.shipmentId })
    if (!updated) throw new ManualShipmentError('SHIPMENT_INTEGRITY')
    return { token, expiresAt }
  })
}
