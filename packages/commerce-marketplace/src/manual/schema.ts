import { sql } from 'drizzle-orm'
import { check, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import { fulfillmentDbSchema, shipment, type ShipmentStatus } from '@openprim/commerce-fulfillment'
import type { CreateManualShipmentInput } from './types.js'

export const manualShipment = pgTable('manual_shipment', {
  shipmentId: uuid('shipment_id').primaryKey().references(() => shipment.id),
  orderId: uuid('order_id').notNull(),
  operationId: text('operation_id').notNull(),
  vendorId: text('vendor_id'),
  pickupLocationId: text('pickup_location_id'),
  originalRequest: jsonb('original_request').$type<CreateManualShipmentInput>().notNull(),
  confirmedAt: timestamp('confirmed_at', { withTimezone: true }).default(sql`NULL`),
  pickupProofHash: text('pickup_proof_hash'),
  pickupProofExpiresAt: timestamp('pickup_proof_expires_at', { withTimezone: true }),
}, t => [
  uniqueIndex('manual_shipment_order_operation_uq').on(t.orderId, t.operationId),
  check('manual_shipment_proof_pair_chk', sql`(${t.pickupProofHash} IS NULL) = (${t.pickupProofExpiresAt} IS NULL)`),
  check('manual_shipment_proof_hash_chk', sql`${t.pickupProofHash} IS NULL OR ${t.pickupProofHash} ~ '^[0-9a-f]{64}$'`),
])
export const manualShipmentEvent = pgTable('manual_shipment_event', {
  id: uuid('id').primaryKey().defaultRandom(),
  shipmentId: uuid('shipment_id').notNull().references(() => shipment.id),
  operationId: text('operation_id').notNull(),
  actorKey: text('actor_key').notNull(),
  command: jsonb('command').$type<Record<string, string>>().notNull(),
  fromStatus: text('from_status').$type<ShipmentStatus>(),
  toStatus: text('to_status').$type<ShipmentStatus>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [uniqueIndex('manual_shipment_event_operation_uq').on(t.shipmentId, t.operationId)])
export const manualFulfillmentDbSchema = { ...fulfillmentDbSchema, manualShipment, manualShipmentEvent }
export type ManualFulfillmentDbSchema = typeof manualFulfillmentDbSchema
