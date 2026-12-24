import type { PaymentProvider, RefundRequest, RefundResult } from '@openprim/billing'
import type { OrderActor } from '../types.js'

export type ReturnStatus =
  | 'requested'
  | 'approved'
  | 'in_transit'
  | 'received'
  | 'refunded'
  | 'rejected'

export type RefundLine = {
  orderLineId: string
  qty: number
  amount: bigint
}

export type ReturnState = {
  status: ReturnStatus
  orderId: string
  lines: RefundLine[]
}

export type ReturnCommand =
  | { type: 'buyer.request'; actor: OrderActor }
  | { type: 'buyer.cancel'; actor: OrderActor }
  | { type: 'vendor.approve'; actor: OrderActor }
  | { type: 'vendor.reject'; actor: OrderActor }
  | { type: 'admin.override'; to: ReturnStatus; actor: OrderActor }
  | { type: 'carrier.received'; actor: OrderActor }
  | { type: 'sla.autoApprove'; actor: OrderActor }

export type ReturnEvent =
  | { type: 'return.requested' }
  | { type: 'return.approved' }
  | { type: 'return.rejected' }
  | { type: 'return.cancelled' }
  | { type: 'return.in_transit' }
  | { type: 'return.received' }
  | { type: 'return.refunded' }
  | { type: 'return.overridden'; to: ReturnStatus }

/**
 * Sends a refund. `chargeKey` is the order's `chargeRef` and `refundId` the id of our refund. For PayPal, pass the capture on:
 * `(req) => paypal.refund({ ...req, providerChargeId: req.chargeKey })`.
 */
export type RefundPort = (req: RefundRequest) => Promise<RefundResult>

/** Reads a refund at the provider without sending one, and knows the amounts that it can never send. The payment provider itself fits. */
export type RefundLookup = Pick<PaymentProvider, 'reconcileRefund' | 'checkAmount'>

export type { RefundRequest, RefundResult }
