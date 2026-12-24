/**
 * A payment provider that only remembers what it was asked. In an app this is `stripe(…)` from `@openprim/billing/stripe`, for example.
 * Like some of the real ones, it makes the invoice together with the payment: `emitsInvoiceOnCharge`.
 */
import type { ChargeRequest, PaymentProvider, RefundRequest } from '@openprim/billing'
import type { OpenPayments } from '@openprim/commerce-checkout'

export type CaptureProvider = {
  /** With the two calls that let a cart have one open payment. */
  provider: PaymentProvider & OpenPayments
  charges: ChargeRequest[]
  refunds: RefundRequest[]
}

export function createCaptureProvider(): CaptureProvider {
  const charges: ChargeRequest[] = []
  const refunds: RefundRequest[] = []
  const isPaid = (chargeKey: string) => charges.some((charge) => charge.chargeKey === chargeKey)
  const provider: PaymentProvider & OpenPayments = {
    provider: 'fake-sumit',
    emitsInvoiceOnCharge: true,
    async charge(request) {
      charges.push(request)
      const { chargeKey, amount, currency } = request
      return { kind: 'settled', chargeKey, providerRef: `ref-${chargeKey}`, amount, currency, documentUrls: [`https://invoice.test/${chargeKey}.pdf`] }
    },
    async refund(request) {
      refunds.push(request)
      const { refundKey, chargeKey, amount, currency } = request
      return { kind: 'refunded', refundKey, chargeKey, providerRef: `rref-${refundKey}`, amount, currency }
    },
    async readCharge({ chargeKey }) {
      return { kind: isPaid(chargeKey) ? 'settled' : 'requires_client_action' }
    },
    async cancelCharge({ chargeKey }) {
      return { kind: isPaid(chargeKey) ? 'settled' : 'cancelled' }
    },
    async reconcileRefund() {
      return { kind: 'pending_or_unknown' }
    },
    async parseWebhook() {
      throw new Error('This provider sends no webhooks')
    },
  }
  return { provider, charges, refunds }
}
