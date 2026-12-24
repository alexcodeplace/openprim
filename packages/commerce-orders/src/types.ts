import type { Actor } from '@openprim/util/actor'
import { OrderValidationError } from './errors.js'

export type ProductKind = 'physical' | 'digital' | 'voucher'

export type OrderStatus =
  | 'pending'
  | 'charging'
  | 'paid'
  | 'fulfilled'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'unfulfillable'
  | 'refunded'
  | 'partially_refunded'

export const ORDER_STATUSES: readonly OrderStatus[] = [
  'pending',
  'charging',
  'paid',
  'fulfilled',
  'completed',
  'failed',
  'cancelled',
  'unfulfillable',
  'refunded',
  'partially_refunded',
] as const

export function isOrderStatus(value: string): value is OrderStatus {
  return (ORDER_STATUSES as readonly string[]).includes(value)
}

export type PriceMode = 'inclusive' | 'exclusive'

export type BuyerRef = { userId: string } | { guestEmail: string }

/**
 * Who asks. With `orders.manage` they see and change every order, and without it only what they bought. `vendorId` is the seller they
 * act for: check that they may, before you pass it.
 */
export interface OrderActor extends Actor { vendorId?: string }

export type StepRecord = Record<string, unknown>

export interface OrderLine {
  id: string
  orderId: string
  variantId: string
  kind: ProductKind
  qty: number
  unitPrice: bigint
  lineTotal: bigint
  vendorId: string | null
}

export interface VendorSplit {
  id: string
  orderId: string
  vendorId: string | null
  amount: bigint
  funder: 'platform' | 'vendor'
}

export interface Order {
  id: string
  buyerRef: BuyerRef
  status: OrderStatus
  currency: string
  priceMode: PriceMode
  subtotal: bigint
  shipping: bigint
  tax: bigint
  discount: bigint
  total: bigint
  lines: OrderLine[]
  splits: VendorSplit[]
  /** Each step of the delivery that is done. Without `orders.manage` a step has only its kind, line, status and tracking. */
  fulfillmentState: { steps: Record<string, StepRecord> }
}

/** A line as it was saved. Lines saved without a name or amounts have null there. */
export interface StoredOrderLine extends OrderLine {
  title: string | null
  /** What the buyer paid for the line: discount off, tax in. */
  paidMinor: bigint | null
  /** The tax in `paidMinor`. */
  taxMinor: bigint | null
}

/** An order as it was saved. */
export interface StoredOrder extends Order {
  lines: StoredOrderLine[]
  createdAt: Date
  /** Null until `markPaid`, and for orders that were paid before this was recorded. */
  paidAt: Date | null
}

/** What a seller sees of an order: their own part of it. Who bought it is not there. The name and the address are with the parcel. */
export type VendorOrder = Omit<StoredOrder, 'buyerRef'>

export interface NewOrderLine {
  variantId: string
  kind: ProductKind
  qty: number
  unitPrice: bigint
  lineTotal: bigint
  currency: string
  vendorId?: string | null
  /** The name of the product when it was bought. */
  title?: string
  /** What the buyer pays for the line: discount off, tax in. Give it for every line or for none. */
  paidMinor?: bigint
  /** The tax in `paidMinor`. Give it for every line or for none. */
  taxMinor?: bigint
  /** How the tax was worked out. Saved as JSON, so no bigint. */
  taxEvidence?: object
}

export interface NewVendorSplit {
  vendorId: string | null
  amount: bigint
  funder: 'platform' | 'vendor'
}

export interface NewOrder {
  idempotencyKey: string
  buyerRef: BuyerRef
  currency: string
  priceMode: PriceMode
  subtotal: bigint
  shipping?: bigint
  tax: bigint
  discount: bigint
  total: bigint
  lines: NewOrderLine[]
  splits: NewVendorSplit[]
  /** The part of `tax` that is for shipping. Needed when lines have amounts and shipping is taxed. */
  shippingTaxMinor?: bigint
  /** How the tax on shipping was worked out. Saved as JSON, so no bigint. */
  shippingTaxEvidence?: object
  /** What the tax provider calls this calculation. */
  taxRef?: string
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function assertUuid(value: string, field: string): void {
  if (!UUID_RE.test(value)) {
    throw new OrderValidationError(field)
  }
}

export function assertPositiveInt(qty: number, field = 'qty'): void {
  if (!Number.isInteger(qty) || qty <= 0) {
    throw new OrderValidationError(field)
  }
}

export type Page<T> = { items: T[]; nextCursor: string | null }

export type OrderListFilter = {
  status?: OrderStatus
  /** `nextCursor` of the page before. */
  cursor?: string | null
  limit?: number
}

export const ORDER_LIST_DEFAULT_LIMIT = 20
export const ORDER_LIST_MAX_LIMIT = 100
