export { useOrder, useOrderList } from './hooks.js'

export type { OrderLineView, OrdersClient, OrderView, VendorOrderView } from './client.js'

// Errors + guards (§4)
export {
  OrderWireError,
  isOrderWireError,
  isOrderChargeConflictError,
  isOrderIdempotencyConflictError,
  isOrderIntegrityError,
  isOrderNotChargeableError,
  isOrderNotFoundError,
  isOrderValidationError,
  isRefundExceedsPaidError,
  isImmutableFieldError,
} from './errors.js'

// Wire revival (§3)
export { reviveOrder, reviveOrderPage } from './revive.js'

// Core types re-exported so consumers import from one place (§2 — sibling never redefines them).
export type {
  BuyerRef,
  Order,
  OrderLine,
  OrderListFilter,
  OrderStatus,
  Page,
  PriceMode,
  ProductKind,
  StepRecord,
  VendorSplit,
} from '@openprim/commerce-orders'
