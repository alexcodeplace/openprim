import type { Cart, CartLine, PriceSnapshot } from '@openprim/commerce-cart'
import type { BuyerRef, Order, OrdersSchema, ProductKind } from '@openprim/commerce-orders'
import type { FulfillmentPorts } from '@openprim/commerce-fulfillment'
import type {
  ChargeResult,
  IntentStore,
  PaymentProvider,
  SettleChargeDeps,
} from '@openprim/billing'
import type { PromoRejectReason } from '@openprim/commerce-promotions'
import type { PostgresTransaction, TransactionalDatabase } from '@openprim/db'

export type CheckoutInput = {
  /** Load it on your server. Its prices say whether they include tax. */
  cart: Cart
  buyerRef: { userId: string }
  currency: string
  /** Where it goes. The tax is the one of this country. */
  buyerCountry: string
  /** The code that the buyer typed. */
  promoCode?: string
  /** The address, or the way of shipping that the buyer chose, such as `{ service: 'express' }`. Your `shipping` gets it. */
  delivery?: Record<string, string>
  /** For promo codes with `membersOnly`. Only your server knows it. */
  isMember?: boolean
  /**
   * The total that the buyer saw. When it is another one by now, no order is made: the error has the reason `TOTAL_CHANGED` and the new
   * `total`. When the `idempotencyKey` has an open order with another total, it is a `CheckoutRequestConflictError`: take a new key.
   */
  total?: bigint
  idempotencyKey: string
}

/** What `shipping` can count with. Amounts are in the smallest unit, as in your catalog. */
export type ShippingRequest = {
  lines: { variantId: string; qty: number; price: PriceSnapshot; vendorId: string | null; kind: ProductKind }[]
  /** All products, and what the promo code takes off them. */
  subtotal: bigint
  discount: bigint
  currency: string
  buyerRef: { userId: string }
  buyerCountry: string
  /** What the buyer chose. Empty until they did. */
  delivery: Partial<Record<string, string>>
}

/**
 * What the buyer would pay. The amounts are like your prices: when those include tax, so do `subtotal`, `discount` and `shipping`, and
 * together they make the total. Otherwise the tax comes on top. `tax` is all the tax in the total.
 */
export type CheckoutQuote = {
  currency: string
  priceMode: PriceSnapshot['priceMode']
  subtotal: bigint
  discount: bigint
  /** Null when the buyer has to choose first. The total is without shipping then. */
  shipping: bigint | null
  tax: bigint
  total: bigint
  /** Whether the promo code works. Null without one. */
  promo: { ok: true } | { ok: false; reason: PromoRejectReason } | null
}

export type CheckoutDeps<S extends OrdersSchema = OrdersSchema> = Omit<SettleChargeDeps, 'ledger'> & {
  /** Orders, their payments in the ledger and everything else of the checkout are saved here. */
  db: TransactionalDatabase<S>
  fulfillment: FulfillmentPorts
  /**
   * What shipping costs, for example `490n`. With tax, when the prices of the cart have it. Null means that the buyer has to choose
   * first. It runs in the transaction that makes the order, so read your own tables here and don't wait for a carrier. Without it,
   * shipping costs nothing.
   */
  shipping?: (tx: PostgresTransaction<S>, order: ShippingRequest) => Promise<bigint | null> | bigint | null
  /** Runs once per order, in the transaction that marks it paid. */
  onSettle?: (tx: PostgresTransaction<S>, order: Order) => Promise<void>
  /** Runs once per order, in the transaction that marks it failed. Give back here what you held for it, such as stock. */
  onFail?: (tx: PostgresTransaction<S>, order: Order) => Promise<void>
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

/** What the catalog says about the variants of a cart. */
export type CatalogSnapshot = ReadonlyMap<string, CatalogEntry>

export type { BuyerRef, Cart, CartLine, ChargeResult, IntentStore, Order, OrdersSchema, PaymentProvider, PriceSnapshot }
