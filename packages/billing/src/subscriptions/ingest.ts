import type { Schema } from '@openprim/db'
import { InvalidKeyComponentError } from '../errors.js'
import { confirmSettlement, idempotencyKey, type LedgerDbBag, type ProviderEvent } from '../index.js'
import type { SubscriptionProvider } from './port.js'
import type { ParsedSubscriptionWebhook } from './types.js'

const MAX_AMOUNT_MINOR_DIGITS = 21

export interface SubscriptionWebhookProvider extends SubscriptionProvider {
  parseWebhook(rawEvent: unknown): Promise<ParsedSubscriptionWebhook>
}

export type IngestWebhookDeps<S extends Schema = Schema> = LedgerDbBag<S> & {
  provider: SubscriptionWebhookProvider
}

function validateKeyComponent(value: string, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new InvalidKeyComponentError(
      `subscription chargeKey component "${field}" must be non-empty`,
      { field, value: String(value) },
    )
  }
  if (value.includes(':')) {
    throw new InvalidKeyComponentError(
      `subscription chargeKey component "${field}" must not contain ":"`,
      { field, value },
    )
  }
  return value
}

export function buildChargeKey(subscriptionId: string, period: string): string {
  validateKeyComponent(subscriptionId, 'subscriptionId')
  validateKeyComponent(period, 'period')
  return `${subscriptionId}:${period}`
}

function amountMinorToNumber(amountMinor: bigint): number {
  if (amountMinor.toString().replace('-', '').length > MAX_AMOUNT_MINOR_DIGITS) {
    throw new Error(`subscription settlement amountMinor has too many digits, got ${amountMinor}`)
  }
  if (amountMinor < 0n) {
    throw new Error(`subscription settlement amountMinor must be non-negative, got ${amountMinor}`)
  }
  if (amountMinor > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(
      `subscription settlement amountMinor exceeds Number.MAX_SAFE_INTEGER, got ${amountMinor}`,
    )
  }
  return Number(amountMinor)
}

/**
 * Books a payment of a subscription in the ledger, once, and returns it as an event. `chargeKey` and `providerRef` are the
 * `paymentId` of your provider, and `subscriptionId` and `period` say what it was for.
 *
 * When your provider returns no `paymentId`, `chargeKey` is the subscription and the period, and only one payment is booked for it.
 * Another event for the same period is written to `console.error`, because it can be a second payment.
 */
export async function ingestWebhook<S extends Schema = Schema>(
  deps: IngestWebhookDeps<S>,
  rawEvent: unknown,
): Promise<ProviderEvent> {
  const parsed = await deps.provider.parseWebhook(rawEvent)
  if (parsed.kind === 'other') {
    return {
      eventId: parsed.eventId ?? 'subscription:other',
      kind: 'other',
      raw: parsed.raw,
    }
  }

  const { subscriptionId, period, currency, eventId, paymentId, paidAt } = parsed
  const month = buildChargeKey(subscriptionId, period)
  const amount = amountMinorToNumber(parsed.amountMinor)
  const chargeKey = paymentId === undefined ? month : validateKeyComponent(paymentId, 'paymentId')
  if (paymentId === undefined) await bookForPeriod(month, { amount, currency, eventId }, deps)
  // The subscription and the period find an entry that an earlier version made for this payment.
  else await confirmSettlement(paymentId, { amount, currency, providerRef: paymentId, subscriptionId, period, ...(paidAt === undefined ? {} : { paidAt }) }, deps)

  return {
    eventId: eventId ?? chargeKey,
    kind: 'settlement',
    chargeKey,
    providerRef: paymentId ?? subscriptionId,
    amount,
    currency,
    subscriptionId,
    period,
    ...(paidAt === undefined ? {} : { paidAt }),
    amountMinor: parsed.amountMinor,
  }
}

/** Without the ID of the payment, nobody can tell a second payment from a second message about the first one. So it says so. */
async function bookForPeriod<S extends Schema>(
  month: string, { amount, currency, eventId }: { amount: number; currency: string; eventId: string | undefined }, { ledger, db }: LedgerDbBag<S>,
): Promise<void> {
  const saved = await ledger.appendEntry(db, {
    key: idempotencyKey(['charge', month]), delta: BigInt(amount), currency, reason: `settlement:${month}`,
    ...(eventId === undefined ? {} : { ref: { event: eventId }, returnExisting: true }),
  })
  const first = saved?.existing?.event
  if (typeof first !== 'string' || first === eventId) return
  console.error(`Event ${eventId} (${amount} ${currency} in the smallest unit) is not booked: ${month} has the payment of event ${first} already. If this is another payment, book it. Return the provider's paymentId from parseWebhook, and each payment is booked by itself`)
}
