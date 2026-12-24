import type Stripe from 'stripe'
import type { RefundReconciliationRequest, RefundReconciliationResult } from './index.js'
import { toStripeAmount } from './stripe-amount.js'
import { captureRecovery } from './stripe-refund-input.js'

const unknownResult = (): RefundReconciliationResult => ({ kind: 'pending_or_unknown' })
function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}
function refundId(value: unknown): value is string { return typeof value === 'string' && value.length <= 255 && /^(?:re|pyr)_[A-Za-z0-9_]+$/.test(value) }
interface Candidate { id: string; status: unknown }
function complete(candidate: Candidate | null, original: RefundReconciliationRequest): RefundReconciliationResult {
  if (candidate?.status === 'succeeded') return { kind: 'confirmed', providerRefundId: candidate.id, amountMinor: original.amountMinor, currency: original.currency }
  if (candidate?.status === 'failed' || candidate?.status === 'canceled') return { kind: 'definite_failure', code: candidate.status.toUpperCase() }
  return unknownResult()
}
/** Bounded reads only. Missing, truncated or ambiguous evidence never permits another refund. */
export async function readOriginalStripeRefund(client: Stripe, value: RefundReconciliationRequest): Promise<RefundReconciliationResult> {
  const original = captureRecovery(value)
  if (original === null) return { kind: 'definite_failure', code: 'INVALID_AMOUNT' }
  let sent: number
  // Stripe never got an amount that it doesn't take.
  try { sent = toStripeAmount(original.amountMinor, original.currency) } catch { return { kind: 'definite_failure', code: 'INVALID_AMOUNT' } }
  const seen = new Set<string>()
  let cursor: string | undefined, candidate: Candidate | null = null
  try {
    for (let pageNumber = 0; pageNumber < 10; pageNumber++) {
      const result: unknown = await client.refunds.list({ payment_intent: original.providerChargeId, limit: 100,
        ...(cursor === undefined ? {} : { starting_after: cursor }) })
      const page = object(result)
      if (!page || typeof page.has_more !== 'boolean' || !Array.isArray(page.data) || page.data.length > 100) return unknownResult()
      for (let index = 0; index < page.data.length; index++) {
        if (!Object.hasOwn(page.data, index)) return unknownResult()
        const row = object(page.data[index])
        if (!row || !refundId(row.id) || seen.has(row.id)) return unknownResult()
        seen.add(row.id); cursor = row.id
        if (object(row.metadata)?.platformRefundKey !== original.refundKey) continue
        const paymentIntent = typeof row.payment_intent === 'string' ? row.payment_intent : object(row.payment_intent)?.id
        if (candidate !== null || paymentIntent !== original.providerChargeId || row.amount !== sent
          || typeof row.currency !== 'string' || row.currency.toUpperCase() !== original.currency) return unknownResult()
        candidate = { id: row.id, status: row.status }
      }
      if (!page.has_more) return complete(candidate, original)
      if (page.data.length === 0) return unknownResult()
    }
  } catch { return unknownResult() }
  return unknownResult()
}
