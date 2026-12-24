import type Stripe from 'stripe'
import { fromStripeAmount, toStripeAmount } from './stripe-amount.js'

const codes = ['STRIPE_CHARGE_READ_INPUT', 'STRIPE_CHARGE_READ_INVALID', 'STRIPE_CHARGE_READ_AMBIGUOUS', 'STRIPE_CHARGE_READ_UNAVAILABLE'] as const
export type StripeChargeReadErrorCode = typeof codes[number]
export class StripeChargeReadError extends Error {
  override readonly name = 'StripeChargeReadError'
  constructor(readonly code: StripeChargeReadErrorCode) { super(code) }
}
export function isStripeChargeReadError(value: unknown): value is StripeChargeReadError {
  if (value === null || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return row.name === 'StripeChargeReadError' && codes.some(code => row.code === code) && row.message === row.code
}
export interface StripeChargeReadInput {
  chargeKey: string
  providerRef: string | null
  amountMinor: bigint
  currency: string
  livemode: boolean
}
const statuses = ['requires_payment_method', 'requires_confirmation', 'requires_action', 'processing', 'requires_capture', 'succeeded', 'canceled'] as const
export type StripeChargeStatus = typeof statuses[number]
export type StripeChargeObservation = { kind: 'not_observed' } | {
  kind: 'observed'; chargeKey: string; providerRef: string; amountMinor: bigint; currency: string; livemode: boolean
  status: StripeChargeStatus; amountReceivedMinor: bigint; amountCapturableMinor: bigint
  createdAt: Date; cancelledAt: Date | null; clientSecret: string | null
}
function fail(code: StripeChargeReadErrorCode = 'STRIPE_CHARGE_READ_INVALID'): never { throw new StripeChargeReadError(code) }
function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}
function paymentId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 255 && /^pi_[A-Za-z0-9_]+$/.test(value)
}
function capture(value: StripeChargeReadInput): StripeChargeReadInput {
  const row = object(value)
  if (!row) fail('STRIPE_CHARGE_READ_INPUT')
  const { chargeKey, providerRef, amountMinor, currency, livemode } = row
  if (typeof chargeKey !== 'string' || chargeKey.length < 1 || chargeKey.length > 200 || !/^[A-Za-z0-9_:%.-]+$/.test(chargeKey)
    || (providerRef !== null && !paymentId(providerRef)) || typeof amountMinor !== 'bigint' || amountMinor <= 0n
    || typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency) || typeof livemode !== 'boolean') fail('STRIPE_CHARGE_READ_INPUT')
  try { toStripeAmount(amountMinor, currency) } catch { fail('STRIPE_CHARGE_READ_INPUT') }
  return { chargeKey, providerRef, amountMinor, currency, livemode }
}
function immutable(value: unknown, original: StripeChargeReadInput, expectedId?: string): Record<string, unknown> & { id: string } {
  const row = object(value)
  if (!row || row.object !== 'payment_intent' || !paymentId(row.id) || (expectedId !== undefined && row.id !== expectedId)
    || object(row.metadata)?.chargeKey !== original.chargeKey || row.amount !== toStripeAmount(original.amountMinor, original.currency)
    || row.currency !== original.currency.toLowerCase() || row.livemode !== original.livemode) fail()
  return { ...row, id: row.id }
}
function money(value: unknown, { amountMinor, currency }: StripeChargeReadInput): bigint {
  if (typeof value !== 'number' || value < 0) fail()
  let amount: bigint
  try { amount = fromStripeAmount(value, currency) } catch { return fail() }
  return amount > amountMinor ? fail() : amount
}
function time(value: unknown): Date {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 253402300799) fail()
  return new Date(value * 1000)
}
function observation(value: unknown, original: StripeChargeReadInput, expectedId: string): StripeChargeObservation {
  const row = immutable(value, original, expectedId), status = statuses.find(status => row.status === status)
  if (!status) fail()
  const received = money(row.amount_received, original), capturable = money(row.amount_capturable, original)
  const createdAt = time(row.created), cancelledAt = row.canceled_at === null ? null : time(row.canceled_at)
  if (status === 'succeeded') { if (received !== original.amountMinor || capturable !== 0n || cancelledAt !== null) fail() }
  else if (status === 'canceled') { if (received !== 0n || capturable !== 0n || cancelledAt === null || cancelledAt < createdAt) fail() }
  else if (cancelledAt !== null || received === original.amountMinor) fail()
  let clientSecret: string | null = null
  if (status === 'requires_payment_method' || status === 'requires_confirmation' || status === 'requires_action') {
    const secret = row.client_secret, prefix = row.id + '_secret_'
    if (typeof secret !== 'string' || secret.length > 4096 || !secret.startsWith(prefix) || !/^[A-Za-z0-9_]+$/.test(secret.slice(prefix.length))) fail()
    clientSecret = secret
  }
  return { kind: 'observed', chargeKey: original.chargeKey, providerRef: row.id, amountMinor: original.amountMinor,
    currency: original.currency, livemode: original.livemode, status, amountReceivedMinor: received, amountCapturableMinor: capturable,
    createdAt, cancelledAt, clientSecret }
}
async function retrieve(client: Stripe, original: StripeChargeReadInput, id: string): Promise<StripeChargeObservation> {
  let result: unknown
  try { result = await client.paymentIntents.retrieve(id) }
  catch (error) {
    const row = object(error)
    if (row?.statusCode === 404 && row.code === 'resource_missing') return { kind: 'not_observed' }
    return fail('STRIPE_CHARGE_READ_UNAVAILABLE')
  }
  return observation(result, original, id)
}
/** Read original provider facts only. Absence, including delayed search indexing, never authorizes another create. */
export async function readOriginalStripeCharge(client: Stripe, input: StripeChargeReadInput): Promise<StripeChargeObservation> {
  const original = capture(input)
  if (original.providerRef !== null) return retrieve(client, original, original.providerRef)
  let result: unknown
  try { result = await client.paymentIntents.search({ query: "metadata['chargeKey']:'" + original.chargeKey + "'", limit: 2 }) }
  catch { return fail('STRIPE_CHARGE_READ_UNAVAILABLE') }
  const page = object(result)
  if (!page || page.object !== 'search_result' || !Array.isArray(page.data) || page.data.length > 2 || typeof page.has_more !== 'boolean') fail()
  const candidates: string[] = []
  for (let i = 0; i < page.data.length; i++) {
    if (!Object.hasOwn(page.data, i)) fail()
    candidates.push(immutable(page.data[i], original).id)
  }
  if (page.has_more || candidates.length > 1) fail('STRIPE_CHARGE_READ_AMBIGUOUS')
  return candidates.length === 0 ? { kind: 'not_observed' } : retrieve(client, original, candidates[0]!)
}
