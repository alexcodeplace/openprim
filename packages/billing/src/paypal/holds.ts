import { ChargeFailedError, InvalidRequestError } from '../errors.js'
import { assertSameHold, type Hold, holdProvider, type HoldProvider, type HoldRef, type HoldRequest, plainAmount } from '../holds.js'
import { PaypalClient } from './client.js'
import { BUYER_MUST_ACT, CANNOT_BE_PAID, isRefusal, issuesOf, ORDER_ID, orderTotal, TOOK_MONEY, TOOK_NOTHING } from './order-capture.js'
import {
  buildOrderCreateBody, extractApproveUrl, minorUnitsToDecimal, parsePositivePaypalMoney, type PaypalApiError, type PaypalAuthorization,
  type PaypalCaptureRecord, type PaypalChargeRequest, type PaypalCreds, type PaypalOrder, PaypalPayloadError, type PaypalWebhookEvent,
} from './types.js'

const DAY = 24 * 60 * 60 * 1000
/** PayPal's honor period. */
const SAFE_FOR = 3 * DAY
/** A hold ends after 29 days, so it has at most this many honor periods. */
const RENEWALS = 9

/** Holds money at PayPal. Pass `paypal: { returnUrl, cancelUrl }` to `startHold`, as you do for a charge. */
export function paypalHolds(creds: PaypalCreds): Omit<HoldProvider, 'startHold'> & {
  startHold(request: HoldRequest & Pick<PaypalChargeRequest, 'paypal'>): Promise<{ providerRef: string; clientSecret: string }>
} {
  const client = new PaypalClient(creds)
  const post = <T>(path: string, id: string, body: unknown, ok: readonly number[]) => client.requestJson<T>(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'PayPal-Request-Id': id, Prefer: 'return=representation' },
    body: JSON.stringify(body),
  }, ok)

  /** Reads the order. When the buyer has approved it, this is where PayPal reserves the money. */
  async function read(ref: HoldRef): Promise<{ hold: Hold; state: PaypalAuthorization[] }> {
    if (!ORDER_ID.test(ref.providerRef)) throw new InvalidRequestError('providerRef must be a PayPal order ID', { field: 'providerRef' })
    let order: PaypalOrder
    try {
      order = await client.getOrder(ref.providerRef)
    } catch (error) {
      // PayPal forgets an order that nobody approved in time.
      if (issuesOf(error).includes('INVALID_RESOURCE_ID')) return { hold: { kind: 'released' }, state: [] }
      throw error
    }
    const total = orderTotal(order, ref, creds.merchantId)
    if (order.intent !== 'AUTHORIZE') throw new InvalidRequestError(`${ref.providerRef} is a payment, not a hold`, { field: 'providerRef' })
    assertSameHold(ref, total.amountMinor, total.currency)
    if (order.status === 'APPROVED' && authorizationsOf(order).length === 0) {
      try {
        order = await post<PaypalOrder>(`/v2/checkout/orders/${ref.providerRef}/authorize`, crypto.randomUUID(), {}, [200, 201])
      } catch (error) {
        const issues = issuesOf(error)
        const link = issues.some((issue) => BUYER_MUST_ACT.has(issue)) ? extractApproveUrl((error as PaypalApiError).body as PaypalOrder) : null
        if (link) return { hold: { kind: 'waiting', clientSecret: link }, state: [] }
        if (issues.some((issue) => CANNOT_BE_PAID.has(issue))) return { hold: { kind: 'released' }, state: [] }
        if (isRefusal(error) && !issues.includes('ORDER_ALREADY_AUTHORIZED')) throw error
        // Another call did it, or the answer got lost.
        order = await client.getOrder(ref.providerRef)
      }
    }
    return { hold: holdOf(order), state: authorizationsOf(order) }
  }

  /** The hold again with three new days, or PayPal's reason why not. The same hold gets the same answer every time. */
  async function renew(ref: HoldRef, { id }: PaypalAuthorization): Promise<PaypalAuthorization | string> {
    try {
      const renewed = await post<PaypalAuthorization>(`/v2/payments/authorizations/${id}/reauthorize`, `renew:${id}`, {
        amount: inPaypal(ref.amount, ref.currency),
      }, [200, 201])
      return renewed.id && renewed.status === 'CREATED' ? renewed : renewed.status ?? 'UNKNOWN'
    } catch (error) {
      if (!isRefusal(error)) throw error
      return issuesOf(error)[0] ?? `HTTP_${(error as PaypalApiError).status}`
    }
  }

  const inPaypal = (amount: bigint, currency: string) => ({ currency_code: currency.toUpperCase(), value: minorUnitsToDecimal(Number(amount), currency) })

  return holdProvider<PaypalAuthorization[]>({
    async startHold(request) {
      const body = buildOrderCreateBody({ ...request, amount: plainAmount(request.amount, 'a hold') })
      const order = await post<PaypalOrder>('/v2/checkout/orders', request.chargeKey, { ...body, intent: 'AUTHORIZE' }, [200, 201])
      const ref = { chargeKey: request.chargeKey, providerRef: order.id ?? '', amount: request.amount, currency: request.currency }
      // For a key it knows, PayPal answers with the order it has, also when this request asks for something else.
      const total = orderTotal(order, ref, undefined)
      assertSameHold(ref, total.amountMinor, total.currency)
      if (order.intent !== 'AUTHORIZE') throw new InvalidRequestError(`"${request.chargeKey}" is a payment, not a hold`, { field: 'chargeKey' })
      const clientSecret = extractApproveUrl(order)
      if (!clientSecret) throw new PaypalPayloadError(`PayPal order ${ref.providerRef} has no approval link`)
      return { providerRef: ref.providerRef, clientSecret }
    },

    read,

    async capture(ref, amount, found, withoutGuarantee) {
      let authorization = current(found)
      for (let renewals = 0; !withoutGuarantee && authorization && Date.now() >= safeUntil(authorization); renewals += 1) {
        const renewed: PaypalAuthorization | string = renewals < RENEWALS ? await renew(ref, authorization) : 'TOO_MANY_RENEWALS'
        // By PayPal's clock the three days aren't over yet, so the money is still safe.
        if (renewed === 'REAUTHORIZATION_TOO_SOON') break
        if (typeof renewed === 'string') {
          const { hold } = await read(ref)
          return hold.kind === 'held' ? { ...hold, renewalRefused: renewed } : hold
        }
        authorization = renewed
      }
      if (!authorization?.id) throw new PaypalPayloadError(`PayPal does not name the hold of order ${ref.providerRef}`)
      // The same request gets the same answer, so a lost one can be asked for again. `final_capture` refuses any other one.
      const capture = await post<PaypalCaptureRecord>(`/v2/payments/authorizations/${authorization.id}/capture`, `hold:${authorization.id}:${amount}`, {
        amount: inPaypal(amount, ref.currency), final_capture: true,
      }, [200, 201])
      if (TOOK_MONEY.has(capture.status ?? '')) return capturedAs(capture)
      if (capture.status === 'DECLINED' || capture.status === 'FAILED') {
        throw new ChargeFailedError({ chargeKey: ref.chargeKey, providerRef: capture.id ?? authorization.id, status: capture.status })
      }
      return { kind: 'pending', amount }
    },

    async release(_ref, [first]) {
      // An order that nobody approved can't be cancelled at PayPal, and reserves nothing.
      if (!first?.id) return null
      // PayPal frees a renewed hold through the first one, not through the renewal.
      await post(`/v2/payments/authorizations/${first.id}/void`, `void:${first.id}`, {}, [200, 204])
      return { kind: 'released' }
    },

    holdRefOf(event) {
      const { event_type: type, resource } = (event.kind === 'other' ? event.raw ?? {} : {}) as PaypalWebhookEvent
      if (!type || !resource) return undefined
      if (type === 'CHECKOUT.ORDER.APPROVED') return resource.intent === 'AUTHORIZE' && typeof resource.id === 'string' ? resource.id : undefined
      const { related_ids: related } = (resource.supplementary_data ?? {}) as { related_ids?: { order_id?: string; authorization_id?: string } }
      return type.startsWith('PAYMENT.AUTHORIZATION.') || (type.startsWith('PAYMENT.CAPTURE.') && related?.authorization_id) ? related?.order_id : undefined
    },
  })
}

const safeUntil = ({ create_time: made }: PaypalAuthorization): number => {
  const time = Date.parse(made ?? '')
  if (Number.isNaN(time)) throw new PaypalPayloadError('PayPal does not tell when it reserved the money')
  return time + SAFE_FOR
}

/** The hold and its renewals, which are new ones at PayPal. The oldest is first. */
function authorizationsOf(order: PaypalOrder): PaypalAuthorization[] {
  return (order.purchase_units ?? []).flatMap((unit) => unit.payments?.authorizations ?? [])
    .sort((a, b) => Date.parse(a.create_time ?? '') - Date.parse(b.create_time ?? '') || 0)
}

/** The newest one counts. A renewal that was denied leaves the hold before it as it was. */
function current(authorizations: PaypalAuthorization[]): PaypalAuthorization | undefined {
  return authorizations.filter(({ status }) => status !== 'DENIED').at(-1) ?? authorizations.at(-1)
}

function capturedAs({ id, amount }: PaypalCaptureRecord): Hold {
  if (!id || !amount) throw new PaypalPayloadError('PayPal does not tell what it captured')
  const { amountMinor, currency } = parsePositivePaypalMoney(amount)
  return { kind: 'captured', captureRef: id, amount: amountMinor, currency }
}

function holdOf(order: PaypalOrder): Hold {
  const captures = (order.purchase_units ?? []).flatMap((unit) => unit.payments?.captures ?? [])
  const taken = captures.find((capture) => TOOK_MONEY.has(capture.status ?? ''))
  if (taken) return capturedAs(taken)
  const checking = captures.find((capture) => capture.status === 'PENDING')
  if (checking) return { kind: 'pending', ...(checking.amount ? { amount: parsePositivePaypalMoney(checking.amount).amountMinor } : {}) }

  const authorizations = authorizationsOf(order)
  const authorization = current(authorizations)
  if (!authorization) {
    if (order.status === 'VOIDED') return { kind: 'released' }
    const clientSecret = extractApproveUrl(order)
    return clientSecret ? { kind: 'waiting', clientSecret } : { kind: 'pending' }
  }
  // Freeing the first one frees its renewals.
  if ([authorizations[0]?.status, authorization.status].includes('VOIDED') || authorization.status === 'DENIED') return { kind: 'released' }
  // PayPal checked the capture and refused it, and there is only one.
  if (authorization.status !== 'CREATED' && captures.length > 0 && captures.every(({ status }) => TOOK_NOTHING.has(status ?? ''))) return { kind: 'released' }
  // CAPTURED without its capture shows it later.
  if (authorization.status !== 'CREATED') return { kind: 'pending' }
  const endsAt = authorization.expiration_time ? new Date(authorization.expiration_time) : undefined
  if (endsAt && endsAt.getTime() <= Date.now()) return { kind: 'released' }
  return { kind: 'held', safeUntil: new Date(safeUntil(authorization)), ...(endsAt ? { endsAt } : {}) }
}
