import type { RefundRequest, RefundReconciliationRequest } from './index.js'
import { InvalidAmountError, InvalidRequestError } from './errors.js'

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new InvalidRequestError('Invalid Stripe refund request', { field: 'request' })
  return value as Record<string, unknown>
}
export function refundIdentifier(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.length || value.length > 255 || value.trim() !== value
    || /[\x00-\x1f\x7f\ud800-\udfff]/u.test(value)) throw new InvalidRequestError('Invalid Stripe refund identifier', { field })
  return value
}
export function paymentIntentIdentifier(value: unknown, field: string): string {
  const id = refundIdentifier(value, field)
  if (!/^pi_[A-Za-z0-9_]+$/.test(id)) throw new InvalidRequestError('Invalid Stripe PaymentIntent identifier', { field })
  return id
}
/** Capture the original approved tuple before the resolver or SDK can yield to caller mutation. */
export function captureRefund(value: RefundRequest): RefundRequest & { paymentIntentId?: string } {
  const row = record(value), { amount, currency } = row
  if (typeof amount !== 'bigint' || amount <= 0n) {
    throw new InvalidAmountError('Invalid Stripe refund amount', { field: 'amount', value: 'invalid' })
  }
  if (typeof currency !== 'string' || !/^[A-Za-z]{3}$/.test(currency)) throw new InvalidRequestError('Invalid Stripe refund currency', { field: 'currency' })
  return { chargeKey: refundIdentifier(row.chargeKey, 'chargeKey'), refundKey: refundIdentifier(row.refundKey, 'refundKey'),
    refundId: refundIdentifier(row.refundId, 'refundId'), amount, currency: currency.toUpperCase(),
    ...(row.providerChargeId === undefined ? {} : { providerChargeId: paymentIntentIdentifier(row.providerChargeId, 'providerChargeId') }),
    ...(row.paymentIntentId === undefined ? {} : { paymentIntentId: paymentIntentIdentifier(row.paymentIntentId, 'paymentIntentId') }) }
}
export function captureRecovery(value: RefundReconciliationRequest): RefundReconciliationRequest | null {
  const row = record(value), amountMinor = row.amountMinor
  if (typeof amountMinor !== 'bigint' || amountMinor <= 0n) return null
  const currency = row.currency
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) throw new InvalidRequestError('Invalid Stripe refund currency', { field: 'currency' })
  return { providerChargeId: paymentIntentIdentifier(row.providerChargeId, 'providerChargeId'),
    refundKey: refundIdentifier(row.refundKey, 'refundKey'), amountMinor, currency }
}
