import type { Cart, CartLine, PriceSnapshot } from '@openprim/commerce-cart'
import type { BuyerRef, Order, OrdersSchema, ProductKind } from '@openprim/commerce-orders'
import type { FulfillmentPorts } from '@openprim/commerce-fulfillment'
import type {
  ChargeResult,
  IntentStore,
  PaymentProvider,
  SettleChargeDeps,
} from '@openprim/billing'
import type { Transaction, TransactionalDatabase } from '@openprim/db'

export type CheckoutInput = {
  /** @deprecated It was never read. Load the cart on your server and pass it as `cart`. */
  cartId?: string
  cart: Cart
  buyerRef: { userId: string }
  priceMode: 'inclusive' | 'exclusive'
  currency: string
  buyerCountry: string
  idempotencyKey: string
}

export type CheckoutDeps<S extends OrdersSchema = OrdersSchema> = Omit<
  SettleChargeDeps<S>,
  'db'
> & {
  db: TransactionalDatabase<S>
  fulfillment: FulfillmentPorts
  /** Runs once per order, in the transaction that marks it paid. */
  onSettle?: (tx: Transaction<S>, order: Order) => Promise<void>
  /** Runs once per order, in the transaction that marks it failed. Give back here what you held for it, such as stock or a voucher. */
  onFail?: (tx: Transaction<S>, order: Order) => Promise<void>
}

export type PricedLine = {
  variantId: string
  qty: number
  unitNet: bigint
  vat: bigint
  lineTotal: bigint
}

export type StaleSplit = {
  removed: string[]
  updated: { variantId: string; was: bigint; now: bigint }[]
}

export type CatalogEntry = {
  available: boolean
  price: PriceSnapshot
  kind: ProductKind
  title?: string
  /** Catalog product's vendorId — the authoritative source for money attribution (cart lines are client-shaped). */
  vendorId?: string | null
}

/** Checkout-local catalog view — assembled in startCheckout from commerce-catalog reads. */
export type CatalogSnapshot = ReadonlyMap<string, CatalogEntry>

export type { BuyerRef, Cart, CartLine, ChargeResult, IntentStore, Order, OrdersSchema, PaymentProvider, PriceSnapshot }
