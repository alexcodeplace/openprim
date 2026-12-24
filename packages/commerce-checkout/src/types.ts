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

export type CheckoutDeps<S extends OrdersSchema = OrdersSchema> = Omit<SettleChargeDeps, 'ledger'> & {
  /** Orders, their payments in the ledger and everything else of the checkout are saved here. */
  db: TransactionalDatabase<S>
  fulfillment: FulfillmentPorts
  /** Runs once per order, in the transaction that marks it paid. */
  onSettle?: (tx: Transaction<S>, order: Order) => Promise<void>
  /** Runs once per order, in the transaction that marks it failed. Give back here what you held for it, such as stock or a voucher. */
  onFail?: (tx: Transaction<S>, order: Order) => Promise<void>
  /**
   * Keeps a buyer from paying for one cart twice, in two tabs or on two devices. Pass your payments, such as `stripe(…)` from
   * `@openprim/billing/stripe`. Before a cart gets a second order, `startCheckout` asks how the payment of the first one is:
   * - paid or on its way: you get the first order.
   * - still open: the provider cancels it, the first order fails, and the new one starts.
   * - no answer: `PaymentUnclearError`, and nothing was started.
   *
   * `cart.id` has to be the ID of the buyer's cart, and `pushSchema` has to make the table `checkout_cart`.
   */
  onePerCart?: OpenPayments
  /**
   * Money came for an order that had failed or was cancelled. Send it back here, or tell a person. It can run twice for one payment.
   * Without it, `onProblem` gets the payment. Without both, it is written to `console.error`.
   */
  onLatePayment?: (payment: LatePayment) => Promise<void>
}

/** What `onePerCart` needs from a payment provider. Both say how the payment is, with the kinds of `readCharge` in `billing/stripe`. */
export type OpenPayments = {
  readCharge(payment: OpenPayment): Promise<{ kind: string }>
  /** Ends a payment that nobody has paid. Only `cancelled` may mean that no money comes any more. */
  cancelCharge(payment: OpenPayment): Promise<{ kind: string }>
}

export type OpenPayment = { chargeKey: string; providerRef: string; amount: bigint; currency: string }

/** `amount` is in the smallest unit: `5000n` is 50.00 EUR. */
export type LatePayment = { order: Order; providerRef: string; amount: bigint; currency: string }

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
