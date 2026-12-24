import type { OrderActor } from '@openprim/commerce-orders'
import type { Address, Shipment } from '@openprim/commerce-fulfillment'

export type ShipmentRequester = OrderActor | { guestEmail: string }
export interface CreateManualShipmentInput {
  orderId: string
  operationId: string
  lineIds: readonly string[]
  method: 'delivery' | 'pickup'
  address: Address
  pickupLocationId?: string
}
export type ManualShipmentCommand =
  | { kind: 'dispatch'; trackingNumber?: string; carrierName?: string }
  | { kind: 'delivery-reported' }
  | { kind: 'delivery-failed' }
  | { kind: 'pickup-ready' }
  | { kind: 'confirm-receipt' }
  | { kind: 'pickup-collected'; token: string }
  | { kind: 'cancel' }
export interface ManualShipment {
  shipment: Shipment
  method: 'delivery' | 'pickup'
  vendorId: string | null
  pickupLocationId: string | null
  confirmedAt: Date | null
}
