/**
 * `@openprim/billing` — thin money-seam (provider axis + webhook ingest + settle/refund funnels).
 */
import type { Querier, Schema } from '@openprim/db'
import type { AppendEntryInput, AppendEntryResult } from '@openprim/ledger'
import { isOutboundFetchError, readBoundedBytes } from '@openprim/util/outbound-fetch'
import { hashToken } from '@openprim/util/tokens'
import { morning } from './morning.js'
import {
  ChargeConflictError,
  ChargeIntentPendingError,
  InvalidAmountError,
  InvalidRequestError,
  isLedgerOutdatedError,
  LedgerOutdatedError,
  RefundExceedsPaidError,
  WebhookVerificationError,
} from './errors.js'

// ── Provider wire shapes ─────────────────────────────────────────────────────

export type ChargeRequest = {
  chargeKey: string
  amount: number
  currency: string
  metadata?: Record<string, string>
}

export type ChargeResult =
  | {
      kind: 'requires_client_action'
      chargeKey: string
      providerRef: string
      clientSecret: string
    }
  | {
      kind: 'requires_redirect'
      chargeKey: string
      redirectUrl: string
      providerRef?: string
    }
  | {
      kind: 'settled'
      chargeKey: string
      providerRef: string
      amount: number
      currency: string
      documentUrls?: string[]
    }

export type RefundRequest = {
  refundKey: string
  chargeKey: string
  refundId: string
  providerChargeId?: string
  amount: number
}

export type RefundResult =
  | {
      kind: 'refunded'
      /** The key to book the refund under. Stripe's webhook gives the same one. */
      refundKey: string
      chargeKey: string
      providerRef: string
      amount: number
      currency: string
      /** The provider's ID for the payment, if it's not in the request already. */
      providerChargeId?: string
    }
  | { kind: 'pending' }

export type RefundReconciliationRequest = {
  providerChargeId: string
  amountMinor: bigint
  currency: string
  refundKey: string
  /** The charge key the refund was requested with, if the result should name the refund as `refund` would have. */
  chargeKey?: string
}

export type RefundReconciliationResult =
  | {
      kind: 'confirmed'
      providerRefundId: string
      amountMinor: bigint
      currency: string
      /** The `refundKey` that `refund` returns for it, where that is not the key that was sent. */
      refundKey?: string
    }
  | { kind: 'pending_or_unknown' }
  | { kind: 'definite_failure'; code: string }

export type ProviderEvent =
  | {
      eventId: string
      /** The provider's ID for sending this message. `ingestWebhook` takes one message for each. */
      deliveryId?: string
      kind: 'settlement'
      chargeKey: string
      providerRef: string
      amount: number
      currency: string
      documentUrls?: string[]
      subscriptionId?: string
      period?: string
      /** When the buyer paid, as the provider says it. */
      paidAt?: string
      amountMinor?: bigint
    }
  | {
      eventId: string
      deliveryId?: string
      kind: 'refund'
      refundKey: string
      chargeKey: string
      providerChargeId: string
      providerRef: string
      amount: number
      currency: string
      /** The `refundKey` that the refund was requested with, if the provider knows it. */
      requestKey?: string
      subscriptionId?: string
      period?: string
    }
  | {
      eventId: string
      deliveryId?: string
      /** The buyer didn't get the money of a refund, and you have it back. It can come weeks after the refund succeeded. */
      kind: 'refund_failed'
      /** The `refundKey` of the refund. Pass it to `confirmRefundFailed`. */
      refundKey: string
      chargeKey: string
      providerChargeId: string
      providerRef: string
      amount: number
      currency: string
      requestKey?: string
      /** The provider's event. */
      raw: unknown
    }
  | {
      eventId: string
      deliveryId?: string
      /** A try to pay failed, and nothing is booked. The same payment can fail several times and succeed later. */
      kind: 'payment_failed'
      chargeKey: string
      providerRef: string
      /**
       * True when the buyer was done and the money should have come later, such as a bank debit that bounced or a voucher that ran
       * out. Nobody is waiting at the checkout then, so end the order. False when the buyer can try again, as after a refused card.
       */
      onItsWay: boolean
      /** The provider's word for the reason, such as `insufficient_funds`. */
      reason: string
      /** The provider's event. */
      raw: unknown
    }
  | { eventId: string; deliveryId?: string; kind: 'other'; raw: unknown }

export interface PaymentProvider {
  readonly provider: string
  readonly emitsInvoiceOnCharge: boolean
  charge(req: ChargeRequest): Promise<ChargeResult>
  refund(req: RefundRequest): Promise<RefundResult>
  reconcileRefund(req: RefundReconciliationRequest): Promise<RefundReconciliationResult>
  parseWebhook(raw: string, headers: Headers): Promise<ProviderEvent>
}

// ── DedupStore — M5 atomic single-winner claim (host-implemented) ─────────────

/**
 * `dbWebhookEvents` from `@openprim/billing/store-db` is one for Postgres.
 *
 * Host-implemented webhook event dedup. NOT a have-I-seen-it boolean — a
 * single-statement atomic single-winner claim over the provider event id.
 *
 * SQL recipe (host-owned table, billing-owned contract):
 * ```sql
 * INSERT INTO webhook_events (event_id, claimed_at, claim_token)
 * VALUES ($1, now(), $2)
 * ON CONFLICT (event_id) DO UPDATE SET claimed_at = now(), claim_token = $2
 *   WHERE webhook_events.processed_at IS NULL
 *     AND (webhook_events.claimed_at IS NULL
 *          OR webhook_events.claimed_at < now() - INTERVAL '5 min')
 * RETURNING event_id;
 * ```
 * Empty `RETURNING` ⇒ SELECT the row: `processed_at` set ⇒ `'processed'`, otherwise
 * `'in_flight'`. The difference matters: `'processed'` tells the provider to stop, while
 * `'in_flight'` makes it deliver again, because the other delivery may still fail.
 * `markProcessed` sets `processed_at` ONLY after all side-effects (module post + host
 * dispatch) succeed. `releaseClaim` sets `claimed_at = NULL WHERE claim_token = $2 AND
 * processed_at IS NULL`, so a delivery after a failure wins at once instead of waiting for
 * the TTL. The token is new for each delivery: one that outlived the TTL must not release
 * the claim another delivery holds by then.
 *
 * `event_id` is text. Besides the IDs of events it gets one for each payment and refund, which starts like
 * `stripe:refund:` and has at most 64 characters, and one for each delivery that the provider names. A provider can
 * report the same payment or refund in several events, and only one of them reaches `dispatch`.
 *
 * TTL corollary (host contract): the winner's post + dispatch MUST complete well
 * within the claim reclaim TTL — a `dispatch` running longer than the window lets
 * a concurrent redelivery win a FRESH claim and double-fire dispatch; keep dispatch
 * fast (enqueue to jobs/outbox, never do slow work inline), or widen the window
 * past worst-case dispatch latency.
 */
export type WebhookClaim = 'won' | 'processed' | 'in_flight'

export interface DedupStore {
  claim(eventId: string, claimToken: string): Promise<WebhookClaim>
  markProcessed(eventId: string): Promise<void>
  releaseClaim?(eventId: string, claimToken: string): Promise<void>
}

// ── IntentStore — M1/M2 durable charge-intent claim (host-implemented) ────────

/** What was paid, from the row of the intent. `amount` can be the text that a database driver returns for BIGINT. */
export type SettledIntent = { status: 'settled'; amount: number | bigint | string; currency: string; providerRef?: string | null }

/** A charge that isn't settled, from its row. `failed` is closed for good. `providerRef` is null when the provider has given none so far. */
export type OpenIntent = { status: 'pending' | 'failed'; amount: number | bigint | string; currency: string; providerRef?: string | null }

/**
 * `dbIntents` from `@openprim/billing/store-db` is one for Postgres.
 *
 * Host-implemented durable charge-intent record that closes the sync
 * charge→ledger window (spec floor #6 rewrite). Without it `settleCharge` ran
 * `provider.charge()` then the ledger post — a crash in between left the card
 * charged with NO durable record (the MONEY-001 silent charge-without-record,
 * money.md M1). The ledger entry cannot serve as the pending marker: floor #4
 * makes a ledger entry MEAN received money, and it lands only AFTER the charge.
 *
 * The fix mirrors `DedupStore` — the host owns the TABLE, billing owns the
 * CONTRACT + SQL recipe + TTL. A durable `pending` intent is written BEFORE the
 * provider call, so a crash leaves a RECOVERABLE intent, never a silent charge.
 *
 * SQL recipe (host-owned table, billing-owned contract):
 * ```sql
 * -- claimIntent: single-statement atomic single-winner over charge_key.
 * INSERT INTO charge_intents (charge_key, amount, currency, status, claimed_at)
 * VALUES ($1, $2, $3, 'pending', now())
 * ON CONFLICT (charge_key) DO NOTHING
 * RETURNING status;
 * --   non-empty RETURNING ('pending') ⇒ 'won' (this caller inserted it).
 * --   empty RETURNING ⇒ a row already exists → SELECT status, amount, currency, provider_ref:
 * --     status='settled' ⇒ return { status, amount, currency, providerRef } of the row
 * --                        (M2 resolution short-circuit, no-op).
 * --     status='pending' ⇒ return 'pending' (a concurrent in-flight intent OR a
 * --                        prior crash) — do NOT charge again; hand to reconcile.
 * ```
 *
 * RECOVERY DISCRIMINATOR vs `DedupStore`: a duplicate WEBHOOK self-heals because
 * the provider RE-DELIVERS it. A crashed inline CHARGE has nothing re-driving it,
 * so it needs an ACTIVE sweep that ENUMERATES unresolved intents —
 * `listUnsettledIntents`, the method `DedupStore` deliberately lacks. The host
 * crons it and calls `reconcileCharge` on each stale `pending` intent.
 */
export interface IntentStore {
  /**
   * Phase-1 claim. `'won'` ⇒ proceed to charge. A `SettledIntent` ⇒ a resolution
   * already exists ⇒ caller short-circuits (idempotent re-entry). `'pending'`
   * ⇒ a concurrent/crashed in-flight intent ⇒ do NOT charge again.
   *
   * A store that answers `'settled'` doesn't say what was paid. `settleCharge` can't
   * compare it with the request then, and repeats the amount of the request.
   *
   * An `OpenIntent` counts as `'pending'`. With it, `settleSavedCharge` doesn't have to look for the charge in `listUnsettledIntents`,
   * and knows a charge that you closed.
   */
  claimIntent(
    chargeKey: string,
    intent: { amount: number; currency: string },
  ): Promise<'won' | 'pending' | 'settled' | SettledIntent | OpenIntent>
  /** Persist the provider id the instant `charge()` returns → M4 local settle from stored ref. When there is one already, keep it. */
  recordProviderRef(chargeKey: string, providerRef: string): Promise<void>
  /** Flip to settled AFTER `confirmSettlement` posts → `claimIntent` returns `'settled'` on replay. */
  markIntentSettled(chargeKey: string): Promise<void>
  /** The ACTIVE-sweep enumerator (the discriminator vs `DedupStore`). */
  listUnsettledIntents(
    olderThanMs: number,
  ): Promise<Array<{ chargeKey: string; providerRef?: string; amount: number; currency: string }>>
}

// ── Ledger bag ───────────────────────────────────────────────────────────────

/** Pass `{ appendEntry }` from `@openprim/ledger`. */
export type LedgerSeam = {
  appendEntry: {
    // Your database has more tables than the ledger's, and each package names only its own. So this takes any.
    (tx: Querier<any>, input: AppendEntryInput): Promise<AppendEntryResult>
    /**
     * `appendEntry` of `@openprim/ledger` has it. Without it, a payment or refund that may be booked under another key throws
     * `LedgerOutdatedError`. A function of your own around `appendEntry` has to pass it on.
     */
    readonly knowsSameAs?: boolean
  }
}

export type LedgerDbBag<S extends Schema = Schema> = {
  ledger: LedgerSeam
  db: Querier<S>
  /** Gets money that has to go back, see `PaymentProblem`. Without it, that is written to `console.error`. */
  onProblem?: ReportPaymentProblem | undefined
}

/**
 * Money that came and pays for nothing. It is in your account and in the ledger. Tell a person, who looks at it and sends it back
 * with `providerRef` and `amount`.
 */
export type PaymentProblem = {
  /**
   * `second_payment`: another payment had paid for the same thing before. `late_payment`: the order had failed or was cancelled, as
   * `@openprim/commerce-checkout` reports it.
   */
  kind: 'second_payment' | 'late_payment'
  /** For your staff. */
  message: string
  chargeKey: string
  /** The provider's ID for this payment. It is the `providerChargeId` of its refund. */
  providerRef: string
  /** In the smallest unit: 5000 is 50.00 EUR. */
  amount: number
  currency: string
  /** The payment that counts, for `second_payment`. */
  paidBy?: string
}

/** It can run more than once for a payment, so use `providerRef` in the key of a refund. When it throws, the webhook comes again. */
export type ReportPaymentProblem = (problem: PaymentProblem) => void | Promise<void>

/** An earlier ledger ignores the fields of `sameAs` that it doesn't know, and would book the money a second time. So this asks first. */
async function append<S extends Schema>(ledger: LedgerSeam, db: Querier<S>, entry: AppendEntryInput): Promise<AppendEntryResult | undefined> {
  if (entry.sameAs && ledger.appendEntry.knowsSameAs !== true) throw new LedgerOutdatedError()
  return ledger.appendEntry(db, entry)
}

// ── Money helpers ────────────────────────────────────────────────────────────

/**
 * Deterministic idempotency key — stable parts only; never Date.now/random/UUID.
 * Each part is percent-encoded before joining so a host-supplied part containing
 * the `:` separator cannot collide two distinct part-vectors onto one key
 * (e.g. `['refund','ord','1:r']` vs `['refund','ord:1','r']`) — that collision
 * would silently no-op the second `appendEntry` (`inserted:false`) and overstate
 * the ledger. Encoding keeps `join(':')` injective over arbitrary parts.
 */
export function idempotencyKey(parts: readonly string[]): string {
  return parts.map(encodeURIComponent).join(':')
}

/** Integer minor-units → bigint (M7). Unit normalization is the adapter's job. */
export function toMinorUnits(amount: number): bigint {
  if (!Number.isInteger(amount)) {
    throw new Error(`toMinorUnits: amount must be an integer minor-units value, got ${amount}`)
  }
  return BigInt(amount)
}

// ── Settlement funnel ────────────────────────────────────────────────────────

export type SettlementInput = {
  amount: number
  currency: string
  providerRef?: string
  documentUrls?: string[]
  subscriptionId?: string
  period?: string
  paidAt?: string
  /** Whose `providerRef` it is, such as `morning`. `ingestWebhook` fills this in. */
  provider?: string
}

/**
 * Names a payment, so that another one under the same charge key is found. An app can pass any ID it has as `providerRef`, so this
 * only takes Stripe's payment intents, and what the provider's own message has.
 */
function paymentName({ provider, providerRef }: SettlementInput): string | undefined {
  if (!providerRef) return undefined
  if (/^pi_/.test(providerRef)) return `stripe:${providerRef}`
  return provider ? `${provider}:${providerRef}` : undefined
}

/**
 * One payment can have several IDs, such as `pi_1` and `ch_1` at Stripe, an order and a capture at PayPal, or two documents at
 * Morning. Stripe takes money once for a payment intent, so two of those are two payments. Nothing else is certain.
 */
const isPaymentIntent = (name: string) => name.startsWith('stripe:pi_')

/** The provider's clock and the one of the database can differ. */
const CLOCK_DIFFERENCE_MS = 5 * 60_000

/**
 * Where else a payment of a subscription may be in the ledger. Versions up to 0.4.0 booked it under the subscription and its month.
 * An entry from before this payment is for an earlier one in that month.
 */
function otherSettlement(key: string, { providerRef, subscriptionId, period, paidAt }: SettlementInput): AppendEntryInput['sameAs'] {
  if (!providerRef || !subscriptionId || !period) return undefined
  const monthly = idempotencyKey(['charge', `${subscriptionId}:${period}`])
  if (monthly === key) return undefined
  const paid = paidAt === undefined ? NaN : Date.parse(paidAt)
  return { id: providerRef, keys: [monthly], ...(Number.isNaN(paid) ? {} : { since: new Date(paid - CLOCK_DIFFERENCE_MS) }) }
}

/**
 * Books a payment in the ledger, once. Pass the whole result or event as `settlement`: its other fields help to find a payment that
 * an earlier version booked under another key.
 *
 * When another payment intent of Stripe is booked under `chargeKey` already, the buyer paid twice. This one gets an entry of its own,
 * so that its refund adds up to zero with it, and `onProblem` gets it. Any other ID can be the same payment under another name, so
 * that one is not booked, and `console.error` gets a note for a person.
 */
export async function confirmSettlement<S extends Schema>(
  chargeKey: string,
  settlement: SettlementInput,
  { ledger, db, onProblem = logProblem }: LedgerDbBag<S>,
): Promise<void> {
  // A settlement credits the ledger; a negative delta through this funnel would
  // be a silent debit (refunds go through confirmRefund). toMinorUnits already
  // rejects non-integers.
  if (settlement.amount < 0) {
    throw new InvalidAmountError(
      `confirmSettlement: settlement amount must be non-negative, got ${settlement.amount}`,
      { value: settlement.amount, field: 'settlement.amount' },
    )
  }
  const key = idempotencyKey(['charge', chargeKey])
  const sameAs = otherSettlement(key, settlement)
  const payment = paymentName(settlement)
  const entry = {
    delta: toMinorUnits(settlement.amount),
    currency: settlement.currency,
    reason: `settlement:${chargeKey}`,
    ...(payment ? { ref: { payment } } : {}),
  }
  const saved = await append(ledger, db, { key, ...entry, ...(sameAs ? { sameAs } : {}), ...(payment ? { returnExisting: true } : {}) })
  const first = saved?.existing?.payment
  const { providerRef, amount, currency } = settlement
  // An entry of an earlier version doesn't say which payment it is, so it counts as this one.
  if (!payment || !providerRef || typeof first !== 'string' || first === payment) return
  const paidBy = first.slice(first.indexOf(':') + 1)
  if (!isPaymentIntent(first) || !isPaymentIntent(payment)) {
    console.error(`Payment ${providerRef} (${amount} ${currency} in the smallest unit) came for ${chargeKey}, which ${paidBy} had paid. It is not booked, because it can be the same payment under another ID. Look at both at the provider`)
    return
  }
  await append(ledger, db, { key: idempotencyKey(['charge', chargeKey, providerRef]), ...entry })
  await onProblem({
    kind: 'second_payment', chargeKey, providerRef, amount, currency, paidBy,
    message: `Payment ${providerRef} (${amount} ${currency} in the smallest unit) is a second one for ${chargeKey}, which ${paidBy} had paid. Look at both, and send one back`,
  })
}

const logProblem: ReportPaymentProblem = ({ message }) => { console.error(message) }

// ── Refund funnel ────────────────────────────────────────────────────────────

export type RefundConfirmInput = {
  chargeKey: string
  amount: number
  currency: string
  providerRef?: string
  providerChargeId?: string
  requestKey?: string
  subscriptionId?: string
  period?: string
}

/** Stripe's ID for a refund. No other refund has it, so it tells that two keys mean the same one. */
const STRIPE_REFUND_ID = /^(?:re|pyr)_[A-Za-z0-9]{14,}$/
/** The key `@openprim/commerce-orders` gives a refund. Anybody can write another one into the metadata at Stripe. */
const REQUEST_KEY = /^refund:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
/** What Stripe calls a payment. `executeRefund` passes it as the charge key. */
const STRIPE_PAYMENT_ID = /^(?:pi|ch|cs)_/

/**
 * PayPal's refunds of subscription payments. Versions up to 0.4.0 named one after the subscription and the month of the payment when
 * PayPal reported it. The answer of `refundSale` had no key, so apps used their own, mostly the one they had sent to PayPal. Now
 * PayPal's message has that one, too.
 */
function otherPaypalBookings(refundKey: string, id: string, refund: RefundConfirmInput): AppendEntryInput['sameAs'] {
  const { chargeKey, providerChargeId, requestKey, subscriptionId, period } = refund
  if (providerChargeId === undefined && requestKey === undefined) return undefined
  const charges = [chargeKey, providerChargeId, ...(subscriptionId && period ? [`${subscriptionId}:${period}`] : [])]
  const keys = [...charges.flatMap((charge) => charge === undefined ? [] : [idempotencyKey(['refund', charge, id])]), ...(requestKey ? [requestKey] : [])]
    .filter((key) => key !== refundKey)
  return keys.length > 0 ? { id, keys: [...new Set(keys)] } : undefined
}

/**
 * Where else a Stripe refund may be in the ledger. Earlier versions booked it under the payment's ID after `executeRefund` and
 * under the charge key from the webhook, and a purchase books it under the key of its request.
 */
function otherBookings(refundKey: string, refund: RefundConfirmInput): AppendEntryInput['sameAs'] {
  if (refund.providerRef !== undefined && !STRIPE_REFUND_ID.test(refund.providerRef)) return otherPaypalBookings(refundKey, refund.providerRef, refund)

  const [kind, , last, ...rest] = refundKey.split(':')
  const id = refund.providerRef ?? (kind === 'refund' && rest.length === 0 ? last : undefined)
  if (id === undefined || !STRIPE_REFUND_ID.test(id)) return undefined

  const { chargeKey, providerChargeId, requestKey } = refund
  const keyOfCharge = idempotencyKey(['refund', chargeKey, id])
  const keys = [
    keyOfCharge,
    ...(providerChargeId === undefined ? [] : [idempotencyKey(['refund', providerChargeId, id])]),
    ...(requestKey !== undefined && REQUEST_KEY.test(requestKey) ? [requestKey] : []),
  ].filter((key) => key !== refundKey)
  // Without the payment's ID one of the keys is unknown: the caller passed some of the fields, or a result from an earlier version.
  // An app may book the shares of sellers under the same refund, so this only looks where the refund itself can be.
  const isOwnKey = refundKey === keyOfCharge
  if (providerChargeId === undefined && (isOwnKey || REQUEST_KEY.test(refundKey))) {
    const start = isOwnKey && !STRIPE_PAYMENT_ID.test(chargeKey) ? 'refund:pi_' : 'refund:'
    return { id, keys, search: { start, end: `:${id}` } }
  }
  return keys.length > 0 ? { id, keys } : undefined
}

/**
 * Books a refund in the ledger, once. You can call it for the result of the refund and for the webhook's event. Pass the whole
 * result or event as `refund`: its other fields help to find a refund that an earlier version booked under another key.
 */
export async function confirmRefund<S extends Schema>(
  refundKey: string,
  refund: RefundConfirmInput,
  { ledger, db }: LedgerDbBag<S>,
): Promise<void> {
  // M8: reject only the violation billing can see WITHOUT reading ledger state —
  // a non-positive / non-integer amount. Settled-charge existence + the amount cap
  // are HOST preconditions (the host is the refundable-amount authority; it owns the
  // order record). Billing does NOT query ledger tables — reaching around the
  // `appendEntry` seam to read `ledgerEntries` is a swap-survival break (spec floor #8).
  if (!Number.isInteger(refund.amount) || refund.amount <= 0) {
    throw new RefundExceedsPaidError('refund amount must be a positive integer minor-units value', {
      chargeKey: refund.chargeKey,
      amount: refund.amount,
    })
  }

  const sameAs = otherBookings(refundKey, refund)
  await append(ledger, db, {
    key: refundKey,
    delta: -toMinorUnits(refund.amount),
    currency: refund.currency,
    reason: `refund:${refund.chargeKey}:${refundKey}`,
    ...(sameAs ? { sameAs } : {}),
  })
}

/**
 * Books the money of a refund that failed at the bank back into the ledger, once. The refund and this entry add up to zero, also
 * when the refund wasn't booked before or its message comes later. Call it in a transaction, so that both are saved or neither.
 */
export async function confirmRefundFailed<S extends Schema>(
  refundKey: string,
  refund: RefundConfirmInput,
  { ledger, db }: LedgerDbBag<S>,
): Promise<void> {
  await confirmRefund(refundKey, refund, { ledger, db })
  await ledger.appendEntry(db, {
    key: idempotencyKey(['refund_failed', refundKey]),
    delta: toMinorUnits(refund.amount),
    currency: refund.currency,
    reason: `refund_failed:${refund.chargeKey}:${refundKey}`,
  })
}

// ── Charge / refund orchestration ────────────────────────────────────────────

export type SettleChargeDeps<S extends Schema = Schema> = LedgerDbBag<S> & {
  provider: PaymentProvider
  /** Required (floor #6): the durable charge-intent claim that closes the charge→ledger window. */
  intentStore: IntentStore
}

/**
 * M1/M2/M4 three-phase charge: a durable intent is claimed BEFORE the provider
 * call, so a crash between charge and ledger-post leaves a RECOVERABLE `pending`
 * intent rather than a silent charge-without-record (spec floor #6).
 *
 * Order: claimIntent → provider.charge → recordProviderRef → confirmSettlement
 * → markIntentSettled.
 *
 * A `'settled'` claim is the idempotent replay short-circuit — the charge was
 * already settled, so this returns without re-calling the provider (never a
 * double-charge). A `'pending'` claim means a concurrent in-flight attempt OR a
 * prior crash already owns this chargeKey; this call does NOT charge again —
 * recovery is `reconcileCharge`, driven by the host's `listUnsettledIntents`
 * sweep. The provider is called ONLY on a fresh `'won'` claim.
 */
export async function settleCharge<S extends Schema>(
  req: ChargeRequest,
  { provider, ledger, db, intentStore, onProblem }: SettleChargeDeps<S>,
): Promise<ChargeResult> {
  // Phase 1 — durable claim BEFORE any provider effect.
  const claim = await intentStore.claimIntent(req.chargeKey, {
    amount: req.amount,
    currency: req.currency,
  })
  if (claim === 'settled' || (typeof claim === 'object' && claim.status === 'settled')) {
    // M2 resolution short-circuit: already settled → idempotent no-op, with what was paid.
    const { currency, providerRef, ...paid } = typeof claim === 'object' ? claim : { ...req, providerRef: '' }
    const amount = Number(paid.amount)
    if (amount !== req.amount || currency.toUpperCase() !== req.currency.toUpperCase()) {
      throw new ChargeConflictError({ chargeKey: req.chargeKey, amount, currency })
    }
    return { kind: 'settled', chargeKey: req.chargeKey, providerRef: providerRef ?? '', amount, currency }
  }
  // A store can return its row for a pending intent, too.
  if (claim !== 'won') {
    // A concurrent/crashed in-flight intent owns this chargeKey. Charging again
    // risks a double-charge (the provider's dedup window may be short); recovery is reconcileCharge
    // off the host's listUnsettledIntents sweep, never a blind re-charge here.
    throw new ChargeIntentPendingError(req.chargeKey)
  }

  // Phase 2 — provider call, no durable-store lock held (M1: outside any tx).
  const result = await provider.charge(req)

  if (result.kind === 'settled') {
    // Persist the provider ref the instant charge returns → the common sub-window
    // (charge ok, settle crashed) heals from the STORED ref, zero further provider
    // calls (M4). Best-effort: a failure here is non-fatal to settlement (the
    // resolver fallback still recovers), so it must not strand a real charge.
    try {
      await intentStore.recordProviderRef(result.chargeKey, result.providerRef)
    } catch {
      // swallow — settlement proceeds; reconcile's resolver covers a missing ref.
    }
    // Phase 3 — ledger post (idempotent on its own key), then flip the intent.
    await confirmSettlement(
      result.chargeKey,
      {
        amount: result.amount,
        currency: result.currency,
        providerRef: result.providerRef,
        documentUrls: result.documentUrls,
      },
      { ledger, db, onProblem },
    )
    await intentStore.markIntentSettled(result.chargeKey)
  }
  return result
}

// ── Charge-intent recovery (M4 active sweep — never re-charges) ───────────────

/**
 * The host's read of a charge's prior outcome, by chargeKey. Mirrors the
 * `resolvePaymentIntentId` creds-resolver: billing needs a provider fact it does
 * not hold (did the charge actually go through, and for how much), so the host —
 * which owns the order record AND the provider read — supplies it. Returns `null`
 * when the outcome is not yet knowable (leave the intent `pending` for a later
 * sweep). `reconcileCharge` NEVER re-calls `provider.charge` (M4: settle from the
 * stored/resolved ref, zero provider charge calls — re-charge is unsafe past the
 * provider's dedup window).
 */
export type ResolveChargeOutcome = (
  chargeKey: string,
) => Promise<{ settled: boolean; providerRef: string; amount: number; currency: string } | null>

export type ReconcileChargeDeps<S extends Schema = Schema> = LedgerDbBag<S> & {
  intentStore: IntentStore
  resolveChargeOutcome: ResolveChargeOutcome
}

/**
 * Recovery for ONE stale `pending` charge intent (the host crons
 * `listUnsettledIntents` and calls this per entry). Reads the prior outcome via
 * the host resolver; if the charge settled, posts the idempotent
 * `confirmSettlement` and flips the intent — never re-charging. An unsettled /
 * unknown (`null`) outcome leaves the intent `pending` for the next sweep.
 * Returns the action taken (for host observability).
 */
export async function reconcileCharge<S extends Schema>(
  chargeKey: string,
  { intentStore, resolveChargeOutcome, ledger, db, onProblem }: ReconcileChargeDeps<S>,
): Promise<'settled' | 'unresolved'> {
  const outcome = await resolveChargeOutcome(chargeKey)
  if (!outcome || !outcome.settled) {
    return 'unresolved'
  }
  // Idempotent on the namespaced charge key (floor #4): a concurrent settle or a
  // prior reconcile that already posted is a no-op here.
  await confirmSettlement(
    chargeKey,
    { amount: outcome.amount, currency: outcome.currency, providerRef: outcome.providerRef },
    { ledger, db, onProblem },
  )
  await intentStore.markIntentSettled(chargeKey)
  return 'settled'
}

export type RefundChargeDeps<S extends Schema = Schema> = LedgerDbBag<S> & {
  provider: PaymentProvider
}

export async function refundCharge<S extends Schema>(
  req: RefundRequest,
  { provider, ledger, db }: RefundChargeDeps<S>,
): Promise<RefundResult> {
  const result = await provider.refund(req)
  if (result.kind === 'refunded') {
    await confirmRefund(result.refundKey, result, { ledger, db })
  }
  return result
}

// ── Webhook ingest ───────────────────────────────────────────────────────────

/**
 * Host-implemented side-effects for a won, non-duplicate webhook event
 * (fulfilment / status / notify). A payment or refund gets here once, also when the
 * provider reports it in several events. HOST PRECONDITION — `dispatch` MUST be
 * IDEMPOTENT keyed by `event.eventId`, or by `event.providerRef` for a payment or
 * refund: a `markProcessed` failure leaves the claim's `processed_at` NULL, so a post-TTL redelivery re-wins the claim and
 * re-fires `dispatch`. The "keep dispatch fast within the TTL window"
 * (`DedupStore`) contract covers only the CONCURRENT-redelivery double-fire; the
 * post-TTL re-fire is covered ONLY by eventId-keyed dispatch idempotency (enqueue
 * to jobs/outbox keyed on `event.eventId`, never do non-idempotent work inline).
 */
export type WebhookDispatch = (event: ProviderEvent) => Promise<void>

/**
 * Runs before a settlement is booked. Compare `event.amount` and `event.currency` with the order that `event.chargeKey` names.
 * `'reject'` books nothing and skips `dispatch`, and a later settlement of the same charge is booked as usual. Log the payment
 * before you reject it: the provider gets a 200 and does not send it again.
 *
 * Find a payment of a subscription by `event.subscriptionId`. For PayPal, `event.chargeKey` is the subscription and the month here,
 * such as `I-BW452GLLEP1G:2026-07`, as in earlier versions. `dispatch` gets PayPal's ID for the payment there.
 */
export type SettlementPreflight = (event: SettlementEvent) => Promise<'accept' | 'reject'>

type SettlementEvent = Extract<ProviderEvent, { kind: 'settlement' }>

/** Apps that look up a subscription by the charge key of earlier versions must not turn its payments away. */
function forPreflight(provider: string, event: SettlementEvent): SettlementEvent {
  const { subscriptionId, period } = event
  return provider === 'paypal' && subscriptionId && period ? { ...event, chargeKey: `${subscriptionId}:${period}` } : event
}

/**
 * The claim for the money of an event. It has the key too, because `providerRef` can name something that is paid more than once, such
 * as a subscription. A failed try moved no money, and the next one has the same `providerRef`. A charge key can be long, and the
 * column of the store may not be, so a hash stands for a claim of more than 64 characters.
 */
async function moneyClaim(provider: string, event: ProviderEvent): Promise<string[]> {
  if (event.kind === 'other' || event.kind === 'payment_failed' || !event.providerRef) return []
  const claim = idempotencyKey([provider, event.kind, event.providerRef, event.kind === 'settlement' ? event.chargeKey : event.refundKey])
  return [claim.length <= 64 ? claim : `${idempotencyKey([provider, event.kind])}:${(await hashToken(claim)).slice(0, 32)}`]
}

/** The messages of the providers have a few kilobytes. */
const MAX_WEBHOOK_BYTES = 1024 * 1024

export type IngestWebhookDeps<S extends Schema = Schema> = LedgerDbBag<S> & {
  provider: PaymentProvider
  dedupStore: DedupStore
  dispatch: WebhookDispatch
  settlementPreflight?: SettlementPreflight
  /**
   * Gets a Stripe payment for something that another payment had paid already. `dispatch` doesn't get that one then. Without `onProblem`
   * it is written to `console.error`, and `dispatch` gets it like any other.
   */
  onProblem?: ReportPaymentProblem | undefined
}

export async function ingestWebhook<S extends Schema>(
  req: Request,
  { provider, dedupStore, dispatch, ledger, db, settlementPreflight, onProblem }: IngestWebhookDeps<S>,
): Promise<Response> {
  if (req.bodyUsed) {
    // A host misconfiguration, not a forgery: 500 keeps the provider retrying so
    // events deliver once fixed; 400 would permanently drop every event in the
    // misconfig window (400 is reserved for the typed verification failure).
    return new Response('webhook body already consumed — pass raw unparsed bytes', {
      status: 500,
    })
  }

  let raw: string
  try {
    const length = req.headers.get('content-length')
    const body = new Response(req.body, length === null ? {} : { headers: { 'content-length': length } })
    raw = new TextDecoder().decode(await readBoundedBytes(body, { maxBytes: MAX_WEBHOOK_BYTES }))
  } catch (error) {
    if (isOutboundFetchError(error) && error.code === 'too_large') return new Response('webhook body is too large', { status: 413 })
    return new Response('failed to read webhook body', { status: 500 })
  }

  let event: ProviderEvent
  try {
    event = await provider.parseWebhook(raw, req.headers)
  } catch (err) {
    // By code: an entry that is built apart, such as PayPal, throws a class of its own.
    const unverified = (err as Partial<WebhookVerificationError> | null | undefined)?.code === 'WEBHOOK_VERIFICATION_FAILED'
    const status = unverified ? 400 : 500
    return new Response(
      unverified
        ? 'webhook verification failed'
        : 'webhook processing failed',
      { status },
    )
  }

  const claimToken = crypto.randomUUID()
  // A payment or refund can come in several events, and a delivery belongs to one of them. So each has a claim of its own.
  const delivery = event.deliveryId === undefined ? undefined : `${provider.provider}:delivery:${event.deliveryId}`
  const message = delivery === undefined ? [event.eventId] : [event.eventId, delivery]
  const money = await moneyClaim(provider.provider, event)

  const held: string[] = []
  // Best effort: without it the claims expire by themselves.
  const release = async (ids: readonly string[] = held) => {
    for (const id of ids) {
      try {
        await dedupStore.releaseClaim?.(id, claimToken)
      } catch {
        /* the next delivery waits for the TTL */
      }
    }
  }
  const markProcessed = async (ids: readonly string[]) => {
    for (const id of ids) await dedupStore.markProcessed(id)
  }

  for (const id of [...message, ...money]) {
    let claim: WebhookClaim
    try {
      claim = await dedupStore.claim(id, claimToken)
    } catch {
      // Claims run BEFORE any non-idempotent effect — a throw here means no effect
      // ran, so 500 re-runs clean (same reasoning as the parseWebhook recovery path).
      // ingestWebhook owns its Response: never let a claim throw escape (a host that
      // maps an uncaught throw to a non-5xx → provider sees success → no retry → drop).
      await release()
      return new Response('webhook claim failed', { status: 500 })
    }
    if (claim === 'won') {
      held.push(id)
      continue
    }
    if (claim === 'in_flight') {
      // Another delivery is working on it and may still fail, so this one must not report success.
      await release()
      return new Response('webhook is being processed', { status: 503, headers: { 'Retry-After': '60' } })
    }
    // 'processed'. A store written for an earlier version answers 'lost', which was always acknowledged.
    if (id === delivery) {
      await release()
      return new Response('webhook delivery belongs to another event', { status: 400 })
    }
    try {
      await markProcessed(held)
    } catch {
      /* the next delivery ends here again */
    }
    return new Response(null, { status: 200 })
  }

  let reported = false
  try {
    // MODULE-OWNED post (settlement/refund reversal) — runs before dispatch. A
    // transient failure (ledger/DB hiccup) is CAUGHT → 500, claim left UNMARKED
    // (TTL-heals; the post is idempotent on its key → a post-TTL redelivery reposts).
    // ingestWebhook NEVER propagates an unmapped throw — host-framework-independent.
    if (event.kind === 'settlement') {
      if ((await settlementPreflight?.(forPreflight(provider.provider, event))) === 'reject') {
        try {
          await markProcessed(message)
        } catch {
          return new Response('webhook rejection could not be recorded', { status: 500 })
        }
        await release(money)
        return new Response(null, { status: 200 })
      }
      await confirmSettlement(event.chargeKey, { ...event, provider: provider.provider }, {
        ledger, db, ...(onProblem ? { onProblem: async (problem) => { await onProblem(problem); reported = true } } : {}),
      })
    }
  } catch (error) {
    // Any throw from the module-owned post ⇒ 500, the safe retryable default.
    await release()
    return failed(error, 'webhook post failed')
  }

  try {
    if (!reported) await dispatch(event)
  } catch (error) {
    // M6: dispatch threw after its effect — leave the event unprocessed, so the next delivery runs it again.
    await release()
    return failed(error, 'webhook handler failed after dispatch')
  }

  try {
    // The money first: after a stop in between, no other event about it is dispatched again.
    await markProcessed([...money, ...message])
  } catch {
    // markProcessed runs AFTER post+dispatch already succeeded ⇒ the event WAS
    // fully processed, so 200 is truthful, and a 500 would only make the provider
    // deliver a completed event again. The processed_at-stays-NULL
    // residual (a post-TTL redelivery re-fires dispatch) is covered by dispatch
    // IDEMPOTENCY keyed by event id, not this Response. Completes the never-throws
    // invariant: ingestWebhook owns its Response on every await, including the last.
    return new Response(null, { status: 200 })
  }
  return new Response(null, { status: 200 })
}

/** An outdated ledger fails every time until somebody updates it, so this one says why. */
function failed(error: unknown, text: string): Response {
  if (!isLedgerOutdatedError(error)) return new Response(text, { status: 500 })
  console.error(error)
  return new Response(error.message, { status: 500 })
}

// ── Provider factory ─────────────────────────────────────────────────────────

export type BillingProviderName = 'morning' | 'stripe'

export type ProviderFactory = (creds: unknown) => PaymentProvider

export type ProviderFactories = Partial<Record<BillingProviderName, ProviderFactory>>

let providerFactories: ProviderFactories = { morning }

export function setProviderFactories(factories: ProviderFactories): void {
  providerFactories = { ...providerFactories, ...factories }
}

export function getProvider(name: string, creds: unknown): PaymentProvider {
  const factory = providerFactories[name as BillingProviderName]
  if (!factory) {
    throw new Error(
      `No provider factory registered for "${name}". Import @openprim/billing/${name} and register via setProviderFactories.`,
    )
  }
  return factory(creds)
}

export {
  ChargeConflictError,
  isChargeConflictError,
  ChargeFailedError,
  isChargeFailedError,
  ChargeIntentPendingError,
  InvalidAmountError,
  InvalidRequestError,
  isLedgerOutdatedError,
  LedgerOutdatedError,
  RefundExceedsPaidError,
  RefundFailedError,
  WebhookVerificationError,
  UnsupportedOperation,
  isUnsupportedOperation,
} from './errors.js'
