import { sql } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { createInTurn } from '@openprim/db/locking'
import { ManualShipmentError } from './errors.js'
import type { ManualFulfillmentDbSchema } from './schema.js'

/** Call after the existing orders/fulfillment migrations. Owns only the optional manual tables. */
export async function pushManualSchema<S extends ManualFulfillmentDbSchema>(db: Querier<S>): Promise<void> {
  try {
    await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS manual_shipment (
      shipment_id uuid PRIMARY KEY REFERENCES shipment(id),
      order_id uuid NOT NULL, operation_id text NOT NULL, vendor_id text,
      pickup_location_id text, original_request jsonb NOT NULL, confirmed_at timestamptz,
      pickup_proof_hash text, pickup_proof_expires_at timestamptz,
      CONSTRAINT manual_shipment_proof_pair_chk CHECK ((pickup_proof_hash IS NULL) = (pickup_proof_expires_at IS NULL)),
      CONSTRAINT manual_shipment_proof_hash_chk CHECK (pickup_proof_hash IS NULL OR pickup_proof_hash ~ '^[0-9a-f]{64}$')
    )`))
    await db.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS manual_shipment_order_operation_uq ON manual_shipment(order_id,operation_id)`))
    await db.execute(createInTurn(sql`CREATE TABLE IF NOT EXISTS manual_shipment_event (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), shipment_id uuid NOT NULL REFERENCES shipment(id),
      operation_id text NOT NULL, actor_key text NOT NULL, command jsonb NOT NULL,
      from_status text, to_status text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
    )`))
    await db.execute(createInTurn(sql`CREATE UNIQUE INDEX IF NOT EXISTS manual_shipment_event_operation_uq ON manual_shipment_event(shipment_id,operation_id)`))
  } catch {
    throw new ManualShipmentError('SHIPMENT_INTEGRITY', 'schema')
  }
}
