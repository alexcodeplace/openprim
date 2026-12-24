import type { AccountTarget } from '@openprim/ledger/accounts'

/** The tax rate of a line, and where it comes from. `TaxRateEvidence` of `@openprim/tax` is the same type. */
export interface OrderTaxRate { basisPoints: number; jurisdiction: string; ruleRef: string }
export interface OrderFinanceItemInput {
  id: string
  orderLineId: string | null
  vendorId: string | null
  originalNetMinor: bigint
  discountNetMinor: bigint
  taxMinor: bigint
  platformTaxMinor: bigint
  vendorShareMinor: bigint
  rewardBudgetMinor: bigint
  rate: OrderTaxRate
}
export interface OrderAccountFunding extends AccountTarget { reservationId: string; amountMinor: bigint }
export interface BindOrderFinanceInput {
  orderId: string
  chargeKey: string
  provider: string | null
  externalMinor: bigint
  credit: OrderAccountFunding | null
  items: readonly OrderFinanceItemInput[]
}
export interface OrderFinanceItem extends OrderFinanceItemInput {
  totalMinor: bigint
  externalMinor: bigint
  creditMinor: bigint
  refundedMinor: bigint
  refundedVendorMinor: bigint
  refundedTaxMinor: bigint
  refundedNetMinor: bigint
  refundedExternalMinor: bigint
  refundedCreditMinor: bigint
}
export interface OrderFinance {
  orderId: string
  currency: string
  chargeKey: string
  provider: string | null
  externalMinor: bigint
  creditMinor: bigint
  totalMinor: bigint
  status: 'unpaid' | 'paid'
  providerRef: string | null
  paidAt: Date | null
  items: OrderFinanceItem[]
}
export type OrderPaymentEvidence =
  | { kind: 'provider'; provider: string; providerRef: string; amountMinor: bigint; currency: string; settledAt: Date }
  | { kind: 'account'; currency: string }
export interface RequestOrderRefundInput {
  orderId: string
  operationId: string
  items: readonly { itemId: string; amountMinor: bigint }[]
}
export type OrderFinanceRefundState = 'ready' | 'submitting' | 'pending' | 'unknown' | 'executed' | 'failed'
export interface OrderFinanceRefundItem {
  itemId: string
  amountMinor: bigint
  vendorMinor: bigint
  netMinor: bigint
  taxMinor: bigint
  externalMinor: bigint
  creditMinor: bigint
}
export interface OrderFinanceRefund {
  id: string
  orderId: string
  state: OrderFinanceRefundState
  currency: string
  amountMinor: bigint
  externalMinor: bigint
  creditMinor: bigint
  providerRef: string | null
  errorCode: string | null
  items: OrderFinanceRefundItem[]
}
export interface OrderRefundDispatch extends OrderFinanceRefund {
  refundKey: string
  chargeKey: string
  provider: string | null
  providerChargeRef: string | null
}
export type OrderRefundEvidence =
  | { kind: 'refunded'; provider: string; providerRef: string; amountMinor: bigint; currency: string }
  | { kind: 'account' }
  | { kind: 'pending' | 'unknown' }
  /** `providerRef` is the provider's ID of the refund. A refund that had succeeded fails only with the ID that it succeeded with. */
  | { kind: 'definite_failure'; provider: string; code: string; providerRef?: string | undefined }
export interface ListUnresolvedOrderRefundsInput { limit: number; cursor?: string | null }
export interface UnresolvedOrderRefundsPage {
  items: { refundId: string; orderId: string; state: OrderFinanceRefundState }[]
  nextCursor: string | null
}
