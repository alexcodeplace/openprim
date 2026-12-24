const SUBSCRIPTION_STATUSES = new Set([
  'active',
  'canceled',
  'cancelled',
  'pending',
  'APPROVAL_PENDING',
  'APPROVED',
  'ACTIVE',
  'SUSPENDED',
  'CANCELLED',
  'EXPIRED',
])

export type CreateSubscriptionInput = {
  idempotencyKey: string
  planId: string
  currentPeriod: string
  status?: string
}

export type Subscription = {
  id: string
  status: string
  currentPeriod: string
  planId: string
}

export type ParsedSubscriptionWebhook =
  | {
      kind: 'settlement'
      subscriptionId: string
      period: string
      amountMinor: bigint
      currency: string
      eventId?: string
      /**
       * The provider's ID for this payment. **Always return it,** and the same one in every event about the payment: for Stripe the
       * `pi_…`, never sometimes the invoice or the charge. Each ID gets an entry of its own in the ledger. Without it, only one payment
       * of a subscription is booked for each `period`.
       */
      paymentId?: string
      /** When the buyer paid, as the provider says it. It tells this payment from an earlier one that was booked under the month. */
      paidAt?: string
    }
  | {
      kind: 'other'
      raw: unknown
      eventId?: string
    }

export function validateSubscriptionStatus(status: string): string {
  if (typeof status !== 'string' || !SUBSCRIPTION_STATUSES.has(status)) {
    throw new Error(`unsupported subscription status "${status}"`)
  }
  return status
}
