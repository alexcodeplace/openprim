export { readOriginalStripeCharge, StripeChargeReadError, isStripeChargeReadError } from './stripe-charge-read.js'
export type { StripeChargeReadInput, StripeChargeObservation, StripeChargeStatus, StripeChargeReadErrorCode } from './stripe-charge-read.js'
import { DEFAULT_API_VERSION } from './stripe-api-version.js'
import { isReleasedHold, isStripeHold } from './stripe-hold-mark.js'
import { checkStripeAmount, fromStripeAmount, toStripeAmount } from './stripe-amount.js'
import { cancelCharge, readCharge, readRefund, refundPayment, refundResult, type StripeChargeReading, type StripeChargeRef, type StripePaymentRefund } from './stripe-payments.js'
import { captureRefund, paymentIntentIdentifier } from './stripe-refund-input.js'
import { readOriginalStripeRefund } from './stripe-refund-read.js'
import type { PayoutProvider } from './payouts.js'
import { stripePayouts } from './stripe-payouts.js'
import Stripe from 'stripe'
import { InvalidAmountError, InvalidRequestError, WebhookVerificationError } from './errors.js'
import {
  idempotencyKey,
  type ChargeRequest,
  type ChargeResult,
  type PaymentProvider,
  type ProviderEvent,
  type RefundRequest,
  type RefundReconciliationRequest,
  type RefundReconciliationResult,
  type RefundResult,
} from './index.js'

export type StripeCreds = {
  secretKey: string
  webhookSecret: string
  stripe?: Stripe
  /**
   * Explicit platform charges have no automatic Connect transfer or application fee to reverse. Without it and without
   * `resolvePaymentIntentId`, `refund` reads from the payment whether a seller has to give back a share.
   */
  refundRouting?: 'legacy-connect' | 'platform'
  apiVersion?: string
  /** Host authority for a requested Connect destination + fee tuple. */
  authorizeConnectSplit?: (
    chargeKey: string,
    extras: StripeChargeExtras,
  ) => boolean | Promise<boolean>
  /** Host-owned authoritative lookup for every refund target. */
  resolvePaymentIntentId?: (chargeKey: string) => string | Promise<string>
}

/** Stripe refund calls need the original PaymentIntent id (pi_…). */
export type StripeRefundRequest = RefundRequest & {
  paymentIntentId?: string
}

/**
 * Structured, charge-time-only Stripe Connect inputs. These MONEY-ROUTING
 * fields ride a TYPED request extension — NEVER `metadata` (spec floor #6 /
 * request-extension pattern). `metadata` is a caller-supplied
 * `Record<string,string>`; reading `transfer_data.destination` from it let any
 * caller who could set a metadata key REDIRECT the payout to an arbitrary
 * Connect account (a funds-redirect authorization hole). The adapter now reads
 * the destination/fee ONLY from this typed field and IGNORES the metadata path.
 */
export type StripeChargeExtras = {
  /** Connect account that receives the transfer (acct_…). Routes money → typed, never metadata. */
  connectDestination?: string
  /** Platform application fee in the smallest unit, retained on the platform. */
  applicationFeeAmount?: bigint
}

export type StripeChargeRequest = ChargeRequest & {
  stripe?: StripeChargeExtras
}

/**
 * Resolve the Connect split from the TYPED `req.stripe` extension only. Fails
 * closed: an absent/blank `connectDestination` yields NO `transfer_data` (a
 * normal non-split charge), never a metadata-sourced destination. A present
 * destination must be a non-empty string (a typed-but-empty value is rejected
 * rather than silently dropped onto an undefined transfer).
 */
function parseConnectSplit(extras: StripeChargeExtras | undefined): {
  applicationFeeAmount?: bigint
  transferData?: { destination: string }
} {
  if (!extras) return {}

  let transferData: { destination: string } | undefined
  if (extras.connectDestination !== undefined) {
    if (typeof extras.connectDestination !== 'string' || extras.connectDestination.trim() === '') {
      throw new Error('Stripe charge stripe.connectDestination must be a non-empty Connect account id')
    }
    transferData = { destination: extras.connectDestination }
  }

  // Fail LOUD on a malformed fee — never silently drop it. A dropped fee = the
  // platform commission silently becomes zero and the FULL amount transfers to
  // the vendor (the same silent-money-loss class as the destination footgun).
  // Reject invalid fees before any provider request. Absent = no fee (valid).
  let applicationFeeAmount: bigint | undefined
  if (extras.applicationFeeAmount !== undefined) {
    const fee = extras.applicationFeeAmount
    if (typeof fee !== 'bigint' || fee < 0n) {
      throw new Error(
        `Stripe charge stripe.applicationFeeAmount must be a bigint that is not negative, got ${fee}`,
      )
    }
    applicationFeeAmount = fee
  }

  return { applicationFeeAmount, transferData }
}

/** Whether the key is for real payments. Undefined for a key that doesn't say it. */
function isLiveKey(secretKey: unknown): boolean | undefined {
  const [, mode] = /^(?:sk|rk)_(live|test)_/.exec(String(secretKey)) ?? []
  return mode === undefined ? undefined : mode === 'live'
}

/**
 * Payment methods whose result comes after the buyer was done: bank debits, bank transfers, and vouchers that are paid in a shop.
 * With any other one, also one that is new, the buyer counts as still there.
 */
const PAID_LATER = new Set([
  'acss_debit', 'au_becs_debit', 'bacs_debit', 'nz_bank_account', 'sepa_debit', 'us_bank_account',
  'customer_balance', 'boleto', 'konbini', 'multibanco', 'oxxo',
])

/** Whether the buyer was done when the payment failed. Stripe names a request in the event when somebody's request was refused. */
async function failedOnItsWay(event: Stripe.Event, client: Stripe, intent: Stripe.PaymentIntent): Promise<boolean> {
  if (event.request?.id || !PAID_LATER.has(intent.last_payment_error?.payment_method?.type ?? '')) return false
  // The event may be late, and the buyer has paid in another way since, or is about to.
  const { status } = await client.paymentIntents.retrieve(intent.id)
  return status === 'requires_payment_method' || status === 'canceled'
}

/**
 * Tells what an event means for your own account. Events of connected accounts are `other`, because that money is theirs. So are
 * test events when `live` is true, and live ones when it is false.
 */
export async function classifyStripeEvent(
  event: Stripe.Event,
  client: Stripe,
  live?: boolean,
): Promise<ProviderEvent> {
  const base = { eventId: event.id }

  if (event.account || (live !== undefined && event.livemode === !live)) {
    return { ...base, kind: 'other', raw: event }
  }

  if (event.type === 'payment_intent.succeeded') {
    const pi = event.data.object as Stripe.PaymentIntent
    const chargeKey = pi.metadata?.chargeKey
    if (!chargeKey || isStripeHold(pi)) {
      return { ...base, kind: 'other', raw: event }
    }
    return {
      ...base,
      kind: 'settlement',
      chargeKey,
      providerRef: pi.id,
      amount: fromStripeAmount(pi.amount_received, pi.currency),
      currency: pi.currency.toUpperCase(),
    }
  }

  if (event.type === 'payment_intent.payment_failed') {
    const pi = event.data.object as Stripe.PaymentIntent
    const chargeKey = pi.metadata?.chargeKey
    if (!chargeKey || isStripeHold(pi)) return { ...base, kind: 'other', raw: event }
    const error = pi.last_payment_error
    return {
      ...base,
      kind: 'payment_failed',
      chargeKey,
      providerRef: pi.id,
      onItsWay: await failedOnItsWay(event, client, pi),
      reason: error?.decline_code ?? error?.code ?? 'payment_failed',
      raw: event,
    }
  }

  if (event.type === 'refund.created' || event.type === 'refund.updated' || event.type === 'refund.failed') {
    const refund = event.data.object as Stripe.Refund
    const failed = refund.status === 'failed' || refund.status === 'canceled'
    if (refund.status !== 'succeeded' && !failed) {
      return { ...base, kind: 'other', raw: event }
    }

    const paymentIntentId =
      typeof refund.payment_intent === 'string'
        ? refund.payment_intent
        : refund.payment_intent?.id

    if (!paymentIntentId) {
      return { ...base, kind: 'other', raw: event }
    }

    const pi = await client.paymentIntents.retrieve(paymentIntentId)
    const chargeKey = pi.metadata?.chargeKey
    if (!chargeKey || isReleasedHold(pi, refund)) {
      return { ...base, kind: 'other', raw: event }
    }

    const facts = {
      ...base,
      refundKey: idempotencyKey(['refund', chargeKey, refund.id]),
      chargeKey,
      providerChargeId: paymentIntentId,
      providerRef: refund.id,
      amount: fromStripeAmount(refund.amount ?? 0, refund.currency || pi.currency),
      currency: (refund.currency || pi.currency).toUpperCase(),
      ...(refund.metadata?.platformRefundKey ? { requestKey: refund.metadata.platformRefundKey } : {}),
    }
    return failed ? { ...facts, kind: 'refund_failed', raw: event } : { ...facts, kind: 'refund' }
  }

  return { ...base, kind: 'other', raw: event }
}

/**
 * What Stripe knows of a payment. `charge` saved the charge key with it, and the webhook books refunds under it, so `refund` has to
 * use the same one. It is undefined for a payment that was made elsewhere, and for an API key that may refund but not read payments. The
 * webhook reports no refund of such a payment, and with the same API key it can't report any.
 */
async function savedPayment(client: Stripe, paymentIntentId: string): Promise<{ chargeKey?: string | undefined; currency?: string | undefined }> {
  try {
    const { metadata, currency } = await client.paymentIntents.retrieve(paymentIntentId)
    return { chargeKey: metadata?.chargeKey || undefined, currency: currency?.toUpperCase() }
  } catch (error) {
    if ((error as { statusCode?: unknown } | null)?.statusCode === 403) return {}
    throw error
  }
}

export type { StripeChargeReading, StripeChargeRef, StripeListedRefund, StripePaymentRefund } from './stripe-payments.js'

/** It takes payments, and pays your partners: pass it to `sendReviewedPayout` of `@openprim/affiliate/payouts`. */
export type StripeProvider = Omit<PaymentProvider, 'refund'> & PayoutProvider & {
  /**
   * Sends money back, once per `refundKey`, also when you ask again after days. Without `resolvePaymentIntentId` in the options, pass
   * `providerChargeId`, the payment from your own order.
   */
  refund(request: RefundRequest | StripePaymentRefund): Promise<RefundResult>
  /** Tells how a payment is now, and changes nothing. Call it on the return page and from a timer, or to show the form again. */
  readCharge(ref: StripeChargeRef): Promise<StripeChargeReading>
  /**
   * Ends a payment that nobody has paid, so that nobody can pay it later. It returns what is true afterwards: `settled` when the buyer
   * was faster, and `pending` for a payment that is on its way. Only `cancelled` means that no money comes.
   */
  cancelCharge(ref: StripeChargeRef): Promise<StripeChargeReading>
}

/** With `StripeCreds` you get all of its calls. The second form is for code that has its options as `unknown`. */
type StripeFactory = { (creds: StripeCreds): StripeProvider; (creds: unknown): PaymentProvider }

export const stripe: StripeFactory = (creds: unknown): StripeProvider => {
  const {
    secretKey,
    webhookSecret,
    stripe: injected,
    apiVersion = DEFAULT_API_VERSION,
    authorizeConnectSplit,
    resolvePaymentIntentId,
    refundRouting: routing,
  } = creds as StripeCreds
  // Only a setting that is left out has a default. Null is a mistake, and is refused below.
  const refundRouting = routing === undefined ? 'legacy-connect' : routing

  if ((refundRouting !== 'legacy-connect' && refundRouting !== 'platform')
    || (refundRouting === 'platform' && authorizeConnectSplit !== undefined)) {
    throw new InvalidRequestError('Invalid Stripe refund routing configuration', { field: 'refundRouting' })
  }

  const client =
    injected ??
    new Stripe(secretKey, {
      apiVersion: apiVersion as never,
    })

  return {
    provider: 'stripe',
    emitsInvoiceOnCharge: false,
    checkAmount: checkStripeAmount,
    ...stripePayouts(client),

    async charge(req: ChargeRequest): Promise<ChargeResult> {
      // Connect split rides the TYPED req.stripe extension ONLY — never metadata
      // (which is caller-supplied scalar round-trip data; a metadata-sourced
      // destination is a funds-redirect footgun). Fails closed: no typed
      // destination → a normal non-split charge.
      const stripeExtras = (req as StripeChargeRequest).stripe
      if (refundRouting === 'platform' && stripeExtras !== undefined) {
        throw new InvalidRequestError('Connect inputs are not permitted for platform charges', { field: 'stripe' })
      }
      const { applicationFeeAmount, transferData } = parseConnectSplit(stripeExtras)
      // Fee > amount would transfer a NEGATIVE net to the vendor; fail fast
      // locally instead of relying on Stripe's server-side rejection.
      if (applicationFeeAmount !== undefined && applicationFeeAmount > req.amount) {
        throw new InvalidAmountError(
          `Stripe charge stripe.applicationFeeAmount ${applicationFeeAmount} exceeds the charge amount ${req.amount}`,
          { value: String(applicationFeeAmount), field: 'stripe.applicationFeeAmount' },
        )
      }
      if (
        stripeExtras !== undefined &&
        (!authorizeConnectSplit || !(await authorizeConnectSplit(req.chargeKey, stripeExtras)))
      ) {
        throw new Error('Stripe charge Connect split is not authorized for this chargeKey')
      }
      const currency = req.currency.toLowerCase()

      const params: Stripe.PaymentIntentCreateParams = {
        amount: toStripeAmount(req.amount, currency),
        currency,
        // chargeKey merges LAST: caller metadata must never shadow the key the
        // webhook uses to attribute the settlement (misattribution = wrong ledger
        // post + wrong-order dispatch).
        metadata: {
          ...(req.metadata ?? {}),
          chargeKey: req.chargeKey,
        },
        ...(applicationFeeAmount !== undefined
          ? { application_fee_amount: toStripeAmount(applicationFeeAmount, currency) }
          : {}),
        ...(transferData ? { transfer_data: transferData } : {}),
        automatic_payment_methods: { enabled: true },
      }

      const pi = await client.paymentIntents.create(params, {
        idempotencyKey: req.chargeKey,
      })

      if (pi.status === 'succeeded') {
        return {
          kind: 'settled',
          chargeKey: req.chargeKey,
          providerRef: pi.id,
          amount: fromStripeAmount(pi.amount_received, pi.currency),
          currency: pi.currency.toUpperCase(),
        }
      }

      if (!pi.client_secret) {
        throw new Error('Stripe PaymentIntent missing client_secret for client confirmation')
      }

      return {
        kind: 'requires_client_action',
        chargeKey: req.chargeKey,
        providerRef: pi.id,
        clientSecret: pi.client_secret,
      }
    },

    readCharge: (ref) => readCharge(client, ref),
    cancelCharge: (ref) => cancelCharge(client, ref),

    async refund(req: RefundRequest | StripePaymentRefund): Promise<RefundResult> {
      const original = captureRefund(resolvePaymentIntentId ? req as RefundRequest
        : { ...req, chargeKey: req.chargeKey ?? req.providerChargeId ?? '', refundId: req.refundId ?? req.refundKey })
      if (!resolvePaymentIntentId) {
        const { providerChargeId } = original
        if (providerChargeId !== undefined) return refundPayment(client, { ...original, providerChargeId }, routing)
        throw new Error('Stripe refund requires resolvePaymentIntentId authority in creds')
      }
      const paymentIntent = await resolvePaymentIntentId(original.chargeKey)
      if (!paymentIntent) {
        throw new Error('Stripe refund resolvePaymentIntentId returned no authoritative target')
      }
      paymentIntentIdentifier(paymentIntent, 'resolvedPaymentIntentId')
      if (original.paymentIntentId && original.paymentIntentId !== paymentIntent) {
        throw new Error('Stripe refund paymentIntentId does not match the authoritative charge target')
      }

      if (original.providerChargeId !== undefined && original.providerChargeId !== paymentIntent) {
        throw new InvalidRequestError('providerChargeId does not match original Stripe authority', { field: 'providerChargeId' })
      }

      // Read it before any money moves. Asking for it in the refund's answer would change the request, and Stripe refuses a known
      // idempotency key with another request, so a refund that was open during an update could not be finished.
      const payment = await savedPayment(client, paymentIntent)
      if (payment.currency && payment.currency !== original.currency) {
        throw new InvalidRequestError(`${paymentIntent} was paid in ${payment.currency}, and not in ${original.currency}`, { field: 'currency' })
      }
      const chargeKey = payment.chargeKey ?? original.chargeKey

      const refund = await client.refunds.create(
        {
          payment_intent: paymentIntent,
          amount: toStripeAmount(original.amount, original.currency),
          ...(refundRouting === 'legacy-connect' ? { reverse_transfer: true, refund_application_fee: true } : {}),
          metadata: { platformRefundKey: original.refundKey },
        },
        { idempotencyKey: original.refundKey },
      )

      // Mirror the webhook path (posts only on 'succeeded'): a 'refunded' result
      // drives a reversing ledger post, so a failed/canceled refund must throw —
      // it moved no money, and posting would understate received funds.
      return refundResult(readRefund(refund), { chargeKey: original.chargeKey, savedKey: chargeKey, providerChargeId: paymentIntent, amount: original.amount })
    },

    async reconcileRefund(req: RefundReconciliationRequest): Promise<RefundReconciliationResult> {
      const { chargeKey, ...original } = req
      const result = await readOriginalStripeRefund(client, original)
      if (result.kind !== 'confirmed' || chargeKey === undefined) return result
      try {
        const { chargeKey: saved } = await savedPayment(client, original.providerChargeId)
        return { ...result, refundKey: idempotencyKey(['refund', saved ?? chargeKey, result.providerRefundId]) }
      } catch {
        return { kind: 'pending_or_unknown' }
      }
    },

    async parseWebhook(raw: string, headers: Headers): Promise<ProviderEvent> {
      const sig = headers.get('stripe-signature')
      if (!sig) {
        throw new WebhookVerificationError('missing stripe-signature header')
      }

      let event: Stripe.Event
      try {
        // The synchronous variant cannot run on Workers, where Web Crypto is asynchronous.
        event = await client.webhooks.constructEventAsync(raw, sig, webhookSecret)
      } catch (err) {
        throw new WebhookVerificationError(
          err instanceof Error ? err.message : 'webhook verification failed',
        )
      }

      return classifyStripeEvent(event, client, isLiveKey(secretKey))
    },
  }
}
