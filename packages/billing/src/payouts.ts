/** Provider-neutral, opt-in outgoing payouts. The host owns durable approval and reservation. */
import { idempotencyKey } from './index.js'

/** What a visitor may know. The other codes stay inside. */
const PUBLIC_PAYOUT: Partial<Record<string, number>> = {
  PAYOUT_INVALID_INPUT: 422,
  PAYOUT_UNSUPPORTED_CURRENCY: 422,
  PAYOUT_UNSUPPORTED_RECIPIENT: 422,
  PAYOUT_NOT_FOUND: 404,
  PAYOUT_INACTIVE_ENROLLMENT: 409,
  PAYOUT_BELOW_THRESHOLD: 409,
  PAYOUT_APPROVAL_REQUIRED: 409,
  PAYOUT_ALREADY_SENT: 409,
  PAYOUT_FUNDS_CHANGED: 409,
  PAYOUT_INVALID_STATE: 409,
}

export type PayoutErrorCode =
  | 'PAYOUT_INVALID_INPUT' | 'PAYOUT_INVALID_RESPONSE' | 'PAYOUT_UNSUPPORTED_CURRENCY'
  | 'PAYOUT_UNSUPPORTED_RECIPIENT' | 'PAYOUT_NOT_FOUND' | 'PAYOUT_INACTIVE_ENROLLMENT'
  | 'PAYOUT_BELOW_THRESHOLD' | 'PAYOUT_APPROVAL_REQUIRED' | 'PAYOUT_AUTOMATION_DISABLED'
  | 'PAYOUT_ALREADY_SENT' | 'PAYOUT_FUNDS_CHANGED' | 'PAYOUT_PROVIDER_MISMATCH' | 'PAYOUT_INVALID_STATE'
  | 'PAYOUT_SENT_AFTER_RELEASE'

export class PayoutError extends Error {
  get publicError() { return { code: this.code, status: PUBLIC_PAYOUT[this.code] } }
  readonly _payoutError = 'PayoutError' as const
  override readonly name = 'PayoutError'
  constructor(readonly code: PayoutErrorCode) { super(code) }
}
export function isPayoutError(error: unknown): error is PayoutError {
  return typeof error === 'object' && error !== null && '_payoutError' in error
    && error._payoutError === 'PayoutError' && 'code' in error && typeof error.code === 'string'
    && 'message' in error && typeof error.message === 'string'
}

export interface PayoutRecipient { readonly kind: 'email' | 'account'; readonly id: string }
export interface PayoutRequest {
  readonly payoutId: string
  readonly amountMinor: bigint
  readonly currency: string
  readonly recipient: PayoutRecipient
}
export type PayoutOutcome =
  | { readonly status: 'submitted' | 'pending'; readonly providerRef: string; readonly code?: string }
  | { readonly status: 'paid'; readonly providerRef: string }
  | { readonly status: 'failed' | 'unknown'; readonly providerRef?: string; readonly code: string }
export interface PayoutProvider {
  readonly provider: string
  /** Throws if this provider can never make the payout. Runs before the submission is claimed, so the payout can still be cancelled. */
  checkPayout?(request: PayoutRequest): void | Promise<void>
  /** One submission only. Host durably claims before this call and never retries an uncertain submission. */
  submitPayout(request: PayoutRequest): Promise<PayoutOutcome>
  /** Read-only reconciliation; MUST NOT create a payout on any branch. */
  readPayout(request: PayoutRequest, providerRef: string): Promise<PayoutOutcome>
  /** Looks a payout up by its own ID, for one whose answer never came. Null when there is none. MUST NOT create one either. */
  findPayout?(request: PayoutRequest): Promise<PayoutOutcome | null>
}

const MAX_MINOR = 9_223_372_036_854_775_807n
function validAmount(amount: bigint): void {
  if (typeof amount !== 'bigint' || amount < 0n || amount > MAX_MINOR) throw new PayoutError('PAYOUT_INVALID_INPUT')
}
function validDigits(digits: number): void {
  if (!Number.isInteger(digits) || digits < 0 || digits > 3) throw new PayoutError('PAYOUT_INVALID_INPUT')
}
export function payoutRequestKey(payoutId: string): string {
  if (typeof payoutId !== 'string' || !/^[A-Za-z0-9_-]{1,36}$/.test(payoutId)) throw new PayoutError('PAYOUT_INVALID_INPUT')
  return idempotencyKey(['payout', payoutId])
}
export function formatPayoutAmount(amountMinor: bigint, fractionDigits: number): string {
  validAmount(amountMinor)
  validDigits(fractionDigits)
  if (fractionDigits === 0) return String(amountMinor)
  const scale = 10n ** BigInt(fractionDigits)
  return `${amountMinor / scale}.${String(amountMinor % scale).padStart(fractionDigits, '0')}`
}
export function parsePayoutAmount(value: string, fractionDigits: number): bigint {
  validDigits(fractionDigits)
  if (typeof value !== 'string' || value.length > 23 || !/^(0|[1-9][0-9]*)(\.[0-9]+)?$/.test(value)) throw new PayoutError('PAYOUT_INVALID_INPUT')
  const [whole = '', fraction = ''] = value.split('.')
  if (fraction.length > fractionDigits) throw new PayoutError('PAYOUT_INVALID_INPUT')
  const amount = BigInt(whole) * 10n ** BigInt(fractionDigits) + BigInt(fraction.padEnd(fractionDigits, '0') || '0')
  validAmount(amount)
  return amount
}
export function assertPayoutRequest(input: PayoutRequest): void {
  if (!input || typeof input !== 'object') throw new PayoutError('PAYOUT_INVALID_INPUT')
  payoutRequestKey(input.payoutId)
  validAmount(input.amountMinor)
  if (input.amountMinor === 0n || typeof input.currency !== 'string' || !/^[A-Z]{3}$/.test(input.currency)) throw new PayoutError('PAYOUT_INVALID_INPUT')
  const recipient = input.recipient
  if (!recipient || typeof recipient.id !== 'string' || recipient.id.length > 254) throw new PayoutError('PAYOUT_INVALID_INPUT')
  if (recipient.kind === 'email' && /^[\x21-\x7e]+$/.test(recipient.id) && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(recipient.id)) return
  if (recipient.kind === 'account' && /^[A-Za-z0-9_-]{1,128}$/.test(recipient.id)) return
  throw new PayoutError('PAYOUT_INVALID_INPUT')
}
