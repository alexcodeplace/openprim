import { applyCarrierStatus, carrierStatus } from './status.js'
import { sql } from 'drizzle-orm'
import type { TransactionalDatabase } from '@openprim/db'
import { FulfillmentValidationError } from '../errors.js'
import type { CarrierAdapter } from '../seams.js'
import type { FulfillmentSchema } from '../schema.js'
import { assertUuid, type CarrierTrackResult } from '../types.js'
import { rowToShipment } from './shipment.js'

export async function trackShipment(
  db: TransactionalDatabase<FulfillmentSchema>,
  shipmentId: string,
  carrier: CarrierAdapter,
): Promise<CarrierTrackResult> {
  assertUuid(shipmentId, 'shipmentId')

  const [row] = await db.execute(sql`
    SELECT
      id,
      order_id,
      line_ids,
      address,
      status,
      handling,
      carrier_kind,
      label_id,
      tracking_number,
      created_at,
      updated_at
    FROM shipment
    WHERE id = ${shipmentId}::uuid
  `)
  if (!row || row.handling !== 'carrier') {
    throw new FulfillmentValidationError('shipment')
  }

  const shipment = rowToShipment(row)
  if (!shipment.trackingNumber) {
    throw new FulfillmentValidationError('trackingNumber')
  }

  const trackResult = await carrier.track(shipment.trackingNumber)

  const observed = carrierStatus(trackResult.status)
  const status = await db.transaction(tx => applyCarrierStatus(tx, shipmentId, observed))

  return { ...trackResult, status }
}
