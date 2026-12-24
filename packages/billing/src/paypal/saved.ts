import { InvalidRequestError } from '../errors.js'
import { money } from '../amount.js'
import {
  assertSameCharge, MethodGoneError, type SavedCharge, SavedConflictError, type SavedMethod, type SavedProvider, savedProvider, SavingNotAllowedError,
} from '../saved.js'
import { PaypalClient } from './client.js'
import { CANNOT_BE_PAID, isRefusal, issuesOf, ORDER_ID, orderTotal, TOOK_MONEY, TOOK_NOTHING } from './order-capture.js'
import {
  buildOrderCreateBody, checkPaypalAmount, extractApproveUrl, parsePositivePaypalMoney, PaypalApiError, type PaypalChargeExtras, type PaypalCreds, type PaypalLink,
  type PaypalOrder, PaypalPayloadError, type PaypalWebhookEvent, webAddress,
} from './types.js'
import { paypalOrderId } from './webhook.js'

type StartSave = { saveKey: string; customerRef?: string; paypal: PaypalChargeExtras }
type Vaulted = {
  id?: string
  status?: string
  links?: PaypalLink[]
  customer?: { id?: string }
  payment_source?: { paypal?: { email_address?: string; payer_id?: string } }
}

const VAULT = '/v3/vault'
const VAULT_ID = /^[0-9A-Za-z_-]{1,36}$/
/** The order keeps its payment method here, so that a charge needs nothing but its `providerRef`. */
const METHOD = 'saved:'
/** The buyer has to approve this payment at PayPal. */
const BUYER_MUST_ACT = new Set(['PAYER_ACTION_REQUIRED', 'REDIRECT_PAYER_FOR_ALTERNATE_FUNDING'])
const METHOD_GONE = new Set(['AGREEMENT_ALREADY_CANCELLED', 'BILLING_AGREEMENT_NOT_FOUND'])

/** Saves PayPal accounts and charges them later. PayPal has to approve your account for it: see `SavingNotAllowedError`. */
export function paypalSaved(creds: PaypalCreds): Omit<SavedProvider, 'startSave'> & {
  startSave(request: StartSave): ReturnType<SavedProvider['startSave']>
} {
  const client = new PaypalClient(creds)
  const send = async <T>(method: string, path: string, id?: string, body?: unknown): Promise<T> => {
    try {
      return await client.requestJson<T>(path, {
        method,
        headers: { 'Content-Type': 'application/json', Prefer: 'return=representation', ...(id ? { 'PayPal-Request-Id': id } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }, [200, 201, 202, 204])
    } catch (error) {
      const issues = issuesOf(error)
      if (!(error instanceof PaypalApiError) || (error.status !== 403 && !issues.includes('NOT_ENABLED_TO_VAULT_PAYMENT_SOURCE'))) throw error
      const { name, debug_id: debugId } = (error.body ?? {}) as { name?: string; debug_id?: string }
      throw new SavingNotAllowedError({ issues: issues.length > 0 ? issues : [name ?? 'HTTP_403'], ...(debugId ? { debugId } : {}) })
    }
  }
  const orNull = (error: unknown): null => {
    if (error instanceof PaypalApiError && error.status === 404) return null
    throw error
  }

  async function findMethod(methodRef: string): Promise<SavedMethod | null> {
    if (!VAULT_ID.test(methodRef)) return null
    const found = await send<Vaulted>('GET', `${VAULT}/payment-tokens/${methodRef}`).catch(orNull)
    return found && methodOf(found)
  }

  /** PayPal repeats its answer for three hours. After that, the method is in the customer's list. */
  async function findSaved({ status, customer, payment_source: source }: Vaulted): Promise<Vaulted | undefined> {
    const { payment_tokens: all = [] } = await send<{ payment_tokens?: Vaulted[] }>('GET', `${VAULT}/payment-tokens?customer_id=${customer?.id}`)
    const payer = source?.paypal?.payer_id
    const from = all.filter((each) => payer ? each.payment_source?.paypal?.payer_id === payer : status === 'VAULTED')
    return from.length === 1 ? from[0] : undefined
  }

  return savedProvider<{ methodRef: string; approved: boolean }>({
    checkAmount: checkPaypalAmount,

    async startSave(request) {
      const { saveKey, customerRef, paypal } = request as StartSave
      if (!saveKey) throw new InvalidRequestError('startSave needs a saveKey', { field: 'saveKey' })
      const token = await send<Vaulted>('POST', `${VAULT}/setup-tokens`, `save:${saveKey}`, {
        ...(customerRef ? { customer: { id: customerRef } } : {}),
        payment_source: {
          paypal: {
            usage_type: 'MERCHANT',
            experience_context: {
              return_url: webAddress(paypal?.returnUrl, 'paypal.returnUrl'), cancel_url: webAddress(paypal?.cancelUrl, 'paypal.cancelUrl'),
              shipping_preference: 'NO_SHIPPING',
            },
          },
        },
      })
      const [clientSecret, customer] = [extractApproveUrl(token), token.customer?.id]
      if (!token.id || !customer || !clientSecret) throw new PaypalPayloadError('PayPal does not tell where the buyer can save a payment method')
      if (customerRef && customer !== customerRef) throw new SavedConflictError({ key: saveKey, asked: `customer ${customerRef}`, found: `customer ${customer}` })
      return { providerRef: token.id, customerRef: customer, clientSecret }
    },

    async checkSave({ saveKey, providerRef, customerRef }) {
      if (!VAULT_ID.test(providerRef)) throw new InvalidRequestError('providerRef must be the one that startSave returned', { field: 'providerRef' })
      const token = await send<Vaulted>('GET', `${VAULT}/setup-tokens/${providerRef}`).catch(orNull)
      if (!token) return { kind: 'failed' }
      if (token.customer?.id !== customerRef) throw new InvalidRequestError(`${providerRef} is not the saving of "${saveKey}"`, { field: 'providerRef' })
      if (token.status !== 'APPROVED' && token.status !== 'VAULTED') {
        const clientSecret = extractApproveUrl(token)
        return clientSecret ? { kind: 'waiting', clientSecret } : { kind: 'pending' }
      }
      const saved = await send<Vaulted>('POST', `${VAULT}/payment-tokens`, `save:${providerRef}`, {
        payment_source: { token: { id: providerRef, type: 'SETUP_TOKEN' } },
      }).catch(async (error: unknown) => {
        // Without an answer, nobody knows. Ask again later.
        if (!isRefusal(error)) throw error
        const found = await findSaved(token)
        if (!found && token.status === 'APPROVED') throw error
        return found
      })
      const method = saved && methodOf(saved)
      return method?.customerRef === customerRef ? { kind: 'saved', ...method } : { kind: 'failed' }
    },

    async startCharge({ chargeKey, amount, currency, methodRef }) {
      const { purchase_units: [unit], ...body } = buildOrderCreateBody({ chargeKey, amount, currency })
      const order = await client.requestJson<PaypalOrder>('/v2/checkout/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'PayPal-Request-Id': chargeKey, Prefer: 'return=representation' },
        body: JSON.stringify({ ...body, purchase_units: [{ ...unit, reference_id: METHOD + methodRef }] }),
      }, [200, 201])
      const providerRef = order.id ?? ''
      // For a key it knows, PayPal answers with the order it has, also when this request asks for something else.
      const total = orderTotal(order, { chargeKey, providerRef }, undefined)
      assertSameCharge({ chargeKey, amount, currency }, total.amountMinor, total.currency)
      const found = methodOfOrder(order)
      if (found !== methodRef) throw new SavedConflictError({ key: chargeKey, asked: methodRef, found: found ?? 'no saved payment method' })
      return { providerRef }
    },

    async read(ref) {
      if (!ORDER_ID.test(ref.providerRef)) throw new InvalidRequestError('providerRef must be a PayPal order ID', { field: 'providerRef' })
      let order: PaypalOrder
      try {
        order = await client.getOrder(ref.providerRef)
      } catch (error) {
        // PayPal forgets an order that nobody paid in time.
        const code = issuesOf(error).find((issue) => issue === 'INVALID_RESOURCE_ID')
        if (code) return { charge: { kind: 'declined', code }, state: { methodRef: '', approved: false } }
        throw error
      }
      const total = orderTotal(order, ref, creds.merchantId)
      const methodRef = methodOfOrder(order)
      if (!methodRef) throw new InvalidRequestError(`${ref.providerRef} is not a charge of a saved payment method`, { field: 'providerRef' })
      assertSameCharge(ref, total.amountMinor, total.currency)
      return { charge: chargeOf(order), state: { methodRef, approved: order.status === 'APPROVED' } }
    },

    async take({ chargeKey, providerRef, amount, currency }, { methodRef, approved }) {
      try {
        // PayPal takes the money of an order once. A new ID each time, because it repeats its answer for one it knows, also a refusal.
        const order = await send<PaypalOrder>('POST', `/v2/checkout/orders/${providerRef}/capture`, crypto.randomUUID(), approved ? {} : {
          // MERCHANT tells PayPal that the buyer agreed before and isn't there.
          payment_source: { paypal: { vault_id: methodRef, stored_credential: { payment_initiator: 'MERCHANT', usage: 'SUBSEQUENT' } } },
        })
        const charge = chargeOf(order)
        return charge.kind === 'started' ? { kind: 'pending' } : charge
      } catch (error) {
        const issues = issuesOf(error)
        // A buyer who has approved it can go back to PayPal and pay in another way.
        const buyerCanPay = issues.some((issue) => BUYER_MUST_ACT.has(issue) || (approved && issue === 'INSTRUMENT_DECLINED'))
        const clientSecret = buyerCanPay ? extractApproveUrl((error as PaypalApiError).body as PaypalOrder) : null
        if (clientSecret) return { kind: 'waiting', clientSecret }
        const code = issues.find((issue) => issue === 'INSTRUMENT_DECLINED' || BUYER_MUST_ACT.has(issue) || CANNOT_BE_PAID.has(issue))
        if (code) return { kind: 'declined', code }
        if (issues.some((issue) => METHOD_GONE.has(issue))) throw new MethodGoneError({ methodRef })
        if (issues.includes('DUPLICATE_INVOICE_ID')) throw new SavedConflictError({ key: chargeKey, asked: money(amount, currency), found: 'a payment that PayPal has already' })
        throw error
      }
    },

    findMethod,

    async remove(methodRef) {
      await send('DELETE', `${VAULT}/payment-tokens/${methodRef}`)
    },

    chargeRefOf: (event) => paypalOrderId(event) ?? undefined,

    removedMethodOf(event) {
      const { event_type: type, resource } = (event.kind === 'other' ? event.raw ?? {} : {}) as PaypalWebhookEvent
      return type?.startsWith('VAULT.PAYMENT-TOKEN.DELET') && typeof resource?.id === 'string' ? resource.id : undefined
    },
  })
}

function methodOf({ id, customer, payment_source: source }: Vaulted): SavedMethod {
  if (!id || !customer?.id) throw new PaypalPayloadError('PayPal does not tell whose payment method it is')
  const [, first, rest, domain] = /^(.)(.*)@([^@]+)$/.exec(source?.paypal?.email_address ?? '') ?? []
  return { customerRef: customer.id, methodRef: id, label: domain ? `PayPal ${(rest ?? '').length > 1 ? first : ''}***@${domain}` : 'PayPal' }
}

function methodOfOrder(order: PaypalOrder): string | undefined {
  const reference = order.purchase_units?.[0]?.reference_id
  return reference?.startsWith(METHOD) ? reference.slice(METHOD.length) : undefined
}

function chargeOf(order: PaypalOrder): SavedCharge {
  const captures = (order.purchase_units ?? []).flatMap((unit) => unit.payments?.captures ?? [])
  const taken = captures.find((capture) => TOOK_MONEY.has(capture.status ?? ''))
  if (taken) {
    if (!taken.id) throw new PaypalPayloadError('PayPal does not tell what it captured')
    const { amountMinor, currency } = parsePositivePaypalMoney(taken.amount)
    return { kind: 'captured', captureRef: taken.id, amount: amountMinor, currency }
  }
  // PENDING, or a status added later: the money may still come.
  const checking = captures.find((capture) => !TOOK_NOTHING.has(capture.status ?? ''))
  if (checking) return { kind: 'pending', ...(checking.amount ? { amount: parsePositivePaypalMoney(checking.amount).amountMinor } : {}) }
  if (captures.length > 0 || order.status === 'VOIDED') return { kind: 'declined', code: captures[0]?.status ?? 'VOIDED' }
  // Without its capture, a paid order shows it later.
  if (order.status === 'COMPLETED') return { kind: 'pending' }
  const clientSecret = order.status === 'PAYER_ACTION_REQUIRED' ? extractApproveUrl(order) : null
  return clientSecret ? { kind: 'waiting', clientSecret } : { kind: 'started' }
}
