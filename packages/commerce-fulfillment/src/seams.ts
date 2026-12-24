import type { Order, OrderLine } from '@openprim/commerce-orders'
import type { PostgresTransaction, TransactionalDatabase } from '@openprim/db'
import type { FulfillmentDbSchema } from './schema.js'
import type {
  Address,
  CarrierTrackResult,
  CarrierWebhookResult,
  FulfillmentNotification,
  Label,
} from './types.js'

export interface StorageAdapter {
  put(key: string, body: Uint8Array | ArrayBuffer): Promise<void>
  signedUrl(
    key: string,
    ttlSeconds: number,
  ): Promise<{ url: string; expiresAt?: Date }>
}

export interface CarrierCapabilities {
  webhooks: boolean
  tracking: boolean
}

export interface BuyLabelArgs {
  shipmentId: string
  address: Address
  idempotencyKey: string
}

export interface CarrierAdapter {
  kind: string
  capabilities: CarrierCapabilities
  buyLabel(args: BuyLabelArgs): Promise<Label>
  track(trackingNumber: string): Promise<CarrierTrackResult>
  verifyWebhook(req: Request): Promise<CarrierWebhookResult | null>
}

export interface FulfillmentPorts {
  db: TransactionalDatabase<FulfillmentDbSchema>
  storage: StorageAdapter
  /**
   * Called once for each delivery message, inside the transaction that records it. Save the message with `tx` for a worker to
   * send, and use no other connection of the same pool here. When it throws, nothing is recorded and the next call sends it.
   */
  notify(notification: FulfillmentNotification, tx: PostgresTransaction<FulfillmentDbSchema>): Promise<void>
  resolveBlobKey(line: OrderLine): Promise<string>
  resolveShippingAddress(order: Order): Promise<Address>
  /** The last moment to use the vouchers of a line. It is saved with them when they are made. Without it, or for null, they have no end. */
  voucherExpiresAt?(line: OrderLine, order: Order): Date | null | Promise<Date | null>
  carriers?(kind: string): CarrierAdapter | undefined
}
