import { sql } from 'drizzle-orm'
import type { Transaction } from '@openprim/db'
import type { FulfillmentSchema } from '../schema.js'
import { FulfillmentValidationError } from '../errors.js'
import { CARRIER_SHIPMENT_STATUSES, type CarrierShipmentStatus } from '../types.js'

export function carrierStatus(value: unknown): CarrierShipmentStatus {
  if (typeof value !== 'string' || !CARRIER_SHIPMENT_STATUSES.some(state => state === value)) throw new FulfillmentValidationError('webhookStatus')
  return value as CarrierShipmentStatus
}
/** A delivered observation is final; older preparation states cannot rewind an in-transit parcel. */
export async function applyCarrierStatus(
  tx: Transaction<FulfillmentSchema>, shipmentId: string, observed: CarrierShipmentStatus,
): Promise<CarrierShipmentStatus> {
  const [row] = await tx.execute<{ status: string; handling: string }>(sql`SELECT status, handling FROM shipment WHERE id=${shipmentId}::uuid FOR UPDATE`)
  if (!row || row.handling !== 'carrier') throw new FulfillmentValidationError('shipment')
  const current = carrierStatus(row.status)
  const keep = current === 'delivered'
    || (observed === 'pending' && current !== 'pending')
    || (observed === 'labeled' && (current === 'in_transit' || current === 'failed'))
  const status = keep ? current : observed
  if (status !== current) {
    // A failed delivery has left as well, see `markSent`.
    const left = status === 'in_transit' || status === 'delivered' || status === 'failed'
    const [changed] = await tx.execute<{ status: string }>(sql`UPDATE shipment SET status=${status}, updated_at=now(),
      sent_at=${left ? sql`COALESCE(sent_at, now())` : sql`sent_at`}
      WHERE id=${shipmentId}::uuid AND handling='carrier' AND status=${current} RETURNING status`)
    if (!changed) throw new FulfillmentValidationError('shipment')
  }
  return status
}
