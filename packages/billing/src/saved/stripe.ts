import Stripe from 'stripe'
import { InvalidRequestError } from '../errors.js'
import { money } from '../amount.js'
import { idempotencyKey, type ProviderEvent } from '../index.js'
import {
  assertSameCharge, type SavedCharge, type SavedChargeRef, SavedConflictError, type SavedMethod, type SavedProvider, savedProvider,
} from '../saved.js'
import { checkStripeAmount, fromStripeAmount, toStripeAmount } from '../stripe-amount.js'
import { DEFAULT_API_VERSION } from '../stripe-api-version.js'

/** From 2026-09-30 on, Stripe's API takes no fixed list of payment methods. Only the call that has one asks for this version. */
const WITH_METHOD_LIST = '2026-04-22.dahlia'
/** Marks what this file makes at Stripe. */
const SAVED = { openprim: 'saved' } as const
/** Marks a charge that the buyer may pay at Stripe's form. */
const ASKED = 'openprim_buyer'

/** `type` is Stripe's word for the kind of method, such as `card`. */
type StripeMethod = SavedMethod & { type: string }

/** Saves cards and other payment methods at Stripe, and charges them later. */
export function stripeSaved(secretKey: string, options: { stripe?: Stripe; apiVersion?: string } = {}): SavedProvider {
  if (typeof secretKey !== 'string' || !secretKey.trim()) throw new InvalidRequestError('stripeSaved needs your Stripe secret key', { field: 'secretKey' })
  const client = options.stripe ?? new Stripe(secretKey, { apiVersion: (options.apiVersion ?? DEFAULT_API_VERSION) as never })

  async function findMethod(methodRef: string): Promise<StripeMethod | null> {
    const method = await client.paymentMethods.retrieve(methodRef).catch((error: unknown) => {
      if ((error as { code?: unknown } | null)?.code === 'resource_missing') return null
      throw error
    })
    const customerRef = idOf(method?.customer)
    return method && customerRef ? { customerRef, methodRef: method.id, label: labelOf(method), type: method.type } : null
  }

  async function read(ref: SavedChargeRef): Promise<{ charge: SavedCharge; state: { methodRef: string } }> {
    const intent = await client.paymentIntents.retrieve(ref.providerRef)
    if (intent.metadata.openprim !== SAVED.openprim || intent.metadata.chargeKey !== ref.chargeKey) {
      throw new InvalidRequestError(`${ref.providerRef} is not the charge of "${ref.chargeKey}"`, { field: 'providerRef' })
    }
    assertSameCharge(ref, fromStripeAmount(intent.amount, intent.currency), intent.currency)
    const charge = chargeOf(intent)
    // The buyer gets the form now. When a card is refused there, they can take another one, so the charge isn't over.
    if (charge.kind === 'waiting' && !intent.metadata[ASKED]) await client.paymentIntents.update(intent.id, { metadata: { [ASKED]: 'asked' } })
    return { charge, state: { methodRef: idOf(intent.payment_method) ?? '' } }
  }

  return savedProvider<{ methodRef: string }, StripeMethod>({
    checkAmount: checkStripeAmount,

    async startSave({ saveKey, customerRef }) {
      if (!saveKey) throw new InvalidRequestError('startSave needs a saveKey', { field: 'saveKey' })
      const customer = customerRef ?? (await client.customers.create({ metadata: SAVED }, { idempotencyKey: idempotencyKey(['customer', saveKey]) })).id
      const intent = await client.setupIntents.create({
        customer, usage: 'off_session', automatic_payment_methods: { enabled: true }, metadata: { ...SAVED, saveKey },
      }, { idempotencyKey: idempotencyKey(['save', saveKey]) }).catch(conflict(saveKey, `customer ${customer}`))
      return { providerRef: intent.id, customerRef: customer, clientSecret: secretOf(intent) }
    },

    async checkSave(ref) {
      const intent = await client.setupIntents.retrieve(ref.providerRef, { expand: ['latest_attempt'] })
      if (idOf(intent.customer) !== ref.customerRef || intent.metadata?.saveKey !== ref.saveKey) {
        throw new InvalidRequestError(`${ref.providerRef} is not the saving of "${ref.saveKey}"`, { field: 'providerRef' })
      }
      if (intent.status === 'processing') return { kind: 'pending' }
      if (intent.status === 'canceled') return { kind: 'failed' }
      if (intent.status !== 'succeeded') return { kind: 'waiting', clientSecret: secretOf(intent) }
      const method = await findMethod(reusable(intent))
      if (!method || method.customerRef !== ref.customerRef) return { kind: 'failed' }
      return { kind: 'saved', customerRef: method.customerRef, methodRef: method.methodRef, label: method.label }
    },

    async startCharge({ chargeKey, amount, currency, metadata, customerRef, methodRef }, { type }) {
      // The key is the one that `charge` of the plain provider uses, so two payments can't exist for it.
      const intent = await client.paymentIntents.create({
        amount: toStripeAmount(amount, currency), currency: currency.toLowerCase(), customer: customerRef, payment_method: methodRef,
        // With automatic payment methods, Stripe can ask for a `return_url` when it confirms, and nobody is there to return. When the
        // bank wants the buyer, Stripe's form offers these, and a card beside Link.
        payment_method_types: type === 'link' ? ['link', 'card'] : [type], metadata: { ...metadata, ...SAVED, chargeKey },
      }, { idempotencyKey: chargeKey, apiVersion: WITH_METHOD_LIST }).catch(conflict(chargeKey, `${money(amount, currency)} from ${methodRef}`))
      return { providerRef: intent.id }
    },

    read,

    async take(ref) {
      // `off_session` tells the bank that the buyer agreed before and isn't there.
      const charge = chargeOf(await client.paymentIntents.confirm(ref.providerRef, { off_session: true }))
      return charge.kind === 'waiting' ? (await read(ref)).charge : charge
    },

    findMethod,

    async remove(methodRef) {
      await client.paymentMethods.detach(methodRef)
    },

    chargeRefOf(event) {
      // A direct debit can still fail days after `charge` said `pending`.
      if (event.kind === 'settlement' || event.kind === 'payment_failed') return event.providerRef
      const { type, object } = stripeEvent(event)
      const intent = object as Stripe.PaymentIntent | undefined
      return type?.startsWith('payment_intent.') && intent?.metadata?.openprim === SAVED.openprim ? intent.id : undefined
    },

    removedMethodOf(event) {
      const { type, object } = stripeEvent(event)
      return type === 'payment_method.detached' ? (object as Stripe.PaymentMethod).id : undefined
    },
  })
}

function stripeEvent(event: ProviderEvent): { type?: string; object?: unknown } {
  const { type, data } = (event.kind === 'other' ? event.raw ?? {} : {}) as Partial<Stripe.Event>
  return { type, object: data?.object }
}

const idOf = (one: string | { id: string } | null | undefined): string | null => typeof one === 'string' ? one : one?.id ?? null

/** Stripe refuses a key that it knows with other details. While another call with the same key runs, it refuses that one, too. */
const conflict = (key: string, asked: string) => (error: unknown): never => {
  const { type, code } = (error ?? {}) as { type?: unknown; code?: unknown }
  if (type !== 'StripeIdempotencyError' || code === 'idempotency_key_in_use') throw error
  throw new SavedConflictError({ key, asked, found: 'other details' })
}

function secretOf({ id, client_secret: secret }: { id: string; client_secret: string | null }): string {
  if (!secret) throw new Error(`Stripe does not tell the client_secret of ${id}`)
  return secret
}

/** A payment with iDEAL or Bancontact can't be repeated. It leaves a SEPA mandate, and that one can be charged. */
function reusable({ payment_method: method, latest_attempt: attempt }: Stripe.SetupIntent): string {
  const details = attempt && typeof attempt !== 'string' ? attempt.payment_method_details : null
  return idOf(details?.[details.type as 'ideal']?.generated_sepa_debit) ?? idOf(method) ?? ''
}

/** Brand and last four digits, and nothing else. */
function labelOf(method: Stripe.PaymentMethod): string {
  const details = method[method.type as 'card']
  const name = (details?.brand && details.brand !== 'unknown' ? details.brand : method.type).replaceAll('_', ' ')
  const digits = /^\d{4}$/.test(details?.last4 ?? '') ? ` ${details?.last4}` : ''
  return `${name.charAt(0).toUpperCase()}${name.slice(1)}${digits}`
}

/** The buyer can still pay after one of these. */
const BUYER_MUST_ACT = new Set(['authentication_required', 'payment_intent_authentication_failure'])

function chargeOf(intent: Stripe.PaymentIntent): SavedCharge {
  const error = intent.last_payment_error
  const code = error?.decline_code ?? error?.code
  switch (intent.status) {
    case 'succeeded':
      return { kind: 'captured', captureRef: intent.id, amount: fromStripeAmount(intent.amount_received, intent.currency), currency: intent.currency.toUpperCase() }
    case 'processing':
      return { kind: 'pending', amount: fromStripeAmount(intent.amount, intent.currency) }
    case 'requires_confirmation':
      return { kind: 'started' }
    case 'canceled':
      return { kind: 'declined', code: code ?? 'canceled' }
    case 'requires_payment_method':
      if (code && !intent.metadata[ASKED] && !BUYER_MUST_ACT.has(code) && !BUYER_MUST_ACT.has(error?.code ?? '')) return { kind: 'declined', code }
  }
  return { kind: 'waiting', clientSecret: secretOf(intent) }
}
