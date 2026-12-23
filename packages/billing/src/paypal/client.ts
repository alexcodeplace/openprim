import { fetchInTime, PaypalSubscriptionError, subscriptionStateRequest, type PaypalSubscriptionStateInput, subscriptionCreateBody, subscriptionResourceId, subscriptionSnapshot, subscriptionApproval, subscriptionRevision, subscriptionTransactionPath, subscriptionTransactions, type PaypalSubscriptionCheckoutInput, type PaypalSubscriptionRevisionInput, type PaypalSubscriptionTransactionQuery, type PaypalSubscriptionCheckout, type PaypalSubscriptionSnapshot, type PaypalSubscriptionRevision, type PaypalSubscriptionTransaction } from './subscription-management.js'
import type { RefundRequest, RefundReconciliationRequest } from '../index.js'
import type { CreateSubscriptionInput } from '../subscriptions/index.js'
import { isOutboundFetchError } from '@openprim/util/outbound-fetch'
import { hashToken } from '@openprim/util/tokens'
import {
  buildOrderCreateBody,
  buildSubscriptionCreateBody,
  assertPaymentOfCharge,
  assertPositiveMinorUnits,
  extractCaptureId,
  getPaypalApiBaseUrl,
  getPaypalFetch,
  mapSubscriptionRecord,
  minorUnitsToDecimal,
  pathId,
  type PaypalCapture,
  type PaypalChargeRequest,
  type PaypalCreds,
  PaypalApiError,
  PaypalPayloadError,
  type PaypalOrder,
  type PaypalRefund,
  type PaypalSale,
  type PaypalSubscriptionRecord,
} from './types.js'

/** Names a refund in PayPal's custom_id, which is documented to hold only letters, digits and `-_.,` in a response. */
export const refundReference = (refundKey: string): Promise<string> => hashToken(refundKey)

/** The keys of `refundSale` that PayPal takes as an invoice number: letters and digits, and hyphens as in PayPal's example. */
export const INVOICE_NUMBER = /^[A-Za-z0-9-]{1,38}$/

function encodeBasicAuth(value: string): string {
  return btoa(value)
}

type AccessTokenResponse = {
  access_token?: string
  expires_in?: number
}

export class PaypalClient {
  private readonly fetchImpl: typeof fetch
  private readonly apiBaseUrl: string
  private accessToken: string | null = null
  private accessTokenExpiresAt = 0

  constructor(private readonly creds: PaypalCreds) {
    this.fetchImpl = getPaypalFetch(creds)
    this.apiBaseUrl = getPaypalApiBaseUrl(creds)
  }

  async createPayout(body: Record<string, unknown>, key: string): Promise<unknown> {
    return this.requestJson('/v1/payments/payouts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'PayPal-Request-Id': key },
      body: JSON.stringify(body),
    }, [200, 201])
  }

  async getPayout(batchId: string): Promise<unknown> {
    return this.requestJson(`/v1/payments/payouts/${batchId}?page_size=2`, { method: 'GET' })
  }

  async createOrder(req: PaypalChargeRequest): Promise<PaypalOrder> {
    return this.requestJson<PaypalOrder>('/v2/checkout/orders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'PayPal-Request-Id': req.chargeKey,
      },
      body: JSON.stringify(buildOrderCreateBody(req)),
    }, [200, 201])
  }

  async getOrder(id: string): Promise<PaypalOrder> {
    return this.requestJson<PaypalOrder>(`/v2/checkout/orders/${pathId(id, 'order ID')}`, { method: 'GET' })
  }

  /**
   * Takes the money of an approved order. PayPal allows one capture per order. Each request has an ID of its own, because
   * PayPal repeats its answer for an ID it knows, and a buyer can pay in another way after a declined payment.
   */
  async captureOrder(id: string): Promise<PaypalOrder | null> {
    return this.requestJson<PaypalOrder | null>(
      `/v2/checkout/orders/${pathId(id, 'order ID')}/capture`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'PayPal-Request-Id': crypto.randomUUID(),
          // PayPal leaves the captures out of its default answer.
          Prefer: 'return=representation',
        },
        body: '{}',
      },
      [200, 201, 202, 207],
    )
  }

  async getCapture(id: string): Promise<PaypalCapture> {
    return this.requestJson<PaypalCapture>(`/v2/payments/captures/${pathId(id, 'providerChargeId')}`, {
      method: 'GET',
    })
  }

  async refundCapture(req: RefundRequest): Promise<PaypalRefund> {
    assertPositiveMinorUnits(req.amount, 'refund amount')
    const captureId = extractCaptureId(req)
    const capture = await this.getCapture(captureId)
    assertPaymentOfCharge(capture, captureId, req.chargeKey)
    const currency =
      capture.amount?.currency_code ?? capture.amount?.currency ?? undefined
    if (!currency) throw new PaypalPayloadError('PayPal capture refund requires a currency')

    const refund = await this.requestJson<PaypalRefund>(
      `/v2/payments/captures/${captureId}/refund`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'PayPal-Request-Id': req.refundKey,
          // PayPal leaves the amount out of its default answer.
          Prefer: 'return=representation',
        },
        // Lets findRefund recognise this refund later.
        body: JSON.stringify({
          amount: { currency_code: currency, value: minorUnitsToDecimal(req.amount, currency) },
          custom_id: await refundReference(req.refundKey),
        }),
      },
      [200, 201, 202],
    )
    // The money has moved by now, so read the missing amount instead of reporting a failure.
    if (refund.status !== 'COMPLETED' || !refund.id || refund.amount) return refund
    try {
      return await this.getRefund(refund.id)
    } catch {
      return refund
    }
  }

  /** The one refund made under this key, or undefined. Only reads: PayPal lists the refunds of a capture on its order. */
  async findRefund(captureId: string, refundKey: string): Promise<PaypalRefund | undefined> {
    const found = await this.listRefunds(captureId, refundKey)
    return found?.length === 1 ? found[0] : undefined
  }

  /** The refunds that were made under a refund key, or null when PayPal does not say which order the capture belongs to. */
  async listRefunds(captureId: string, refundKey: string): Promise<PaypalRefund[] | null> {
    const capture = await this.getCapture(captureId)
    const orderId = capture.supplementary_data?.related_ids?.order_id
    if (!orderId) return null
    const order = await this.getOrder(orderId)
    const reference = await refundReference(refundKey)
    return (order.purchase_units ?? [])
      .flatMap((unit) => unit.payments?.refunds ?? [])
      .filter((refund) => refund.custom_id === reference)
  }

  async getRefund(id: string): Promise<PaypalRefund> {
    return this.requestJson<PaypalRefund>(`/v2/payments/refunds/${pathId(id, 'refund ID')}`, { method: 'GET' })
  }

  async getSale(id: string): Promise<PaypalSale> {
    return this.requestJson<PaypalSale>(`/v1/payments/sale/${pathId(id, 'sale ID')}`, { method: 'GET' })
  }

  async getSaleRefund(id: string): Promise<PaypalRefund> {
    return this.requestJson<PaypalRefund>(`/v1/payments/refund/${pathId(id, 'refund ID')}`, { method: 'GET' })
  }

  /** Subscription webhook sale IDs use PayPal's v1 sale refund resource. */
  async refundSale(req: RefundReconciliationRequest): Promise<PaypalRefund> {
    return this.requestJson<PaypalRefund>(
      `/v1/payments/sale/${req.providerChargeId}/refund`,
      { method: 'POST', headers: { 'Content-Type': 'application/json', 'PayPal-Request-Id': req.refundKey },
        body: JSON.stringify({
          amount: { total: `${req.amountMinor / 100n}.${(req.amountMinor % 100n).toString().padStart(2, '0')}`, currency: req.currency },
          // PayPal has it in the refund that the webhook reads, so an app that books under this key has the refund once.
          ...(INVOICE_NUMBER.test(req.refundKey) ? { invoice_number: req.refundKey } : {}),
        }) },
      [200, 201, 202],
    )
  }

  async createSubscription(input: CreateSubscriptionInput) {
    const record = await this.requestJson<PaypalSubscriptionRecord>(
      '/v1/billing/subscriptions',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'PayPal-Request-Id': input.idempotencyKey,
        },
        body: JSON.stringify(buildSubscriptionCreateBody(input)),
      },
      [200, 201],
    )

    return mapSubscriptionRecord(record)
  }

  async cancelSubscription(id: string): Promise<void> {
    await this.requestJson<undefined>(
      `/v1/billing/subscriptions/${pathId(id, 'subscription ID')}/cancel`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ reason: 'Canceled by merchant' }),
      },
      [200, 202, 204],
    )
  }

  async getSubscription(id: string) {
    const record = await this.requestJson<PaypalSubscriptionRecord>(
      `/v1/billing/subscriptions/${pathId(id, 'subscription ID')}`,
      {
        method: 'GET',
      },
    )

    return mapSubscriptionRecord(record)
  }

  async createSubscriptionCheckout(input: PaypalSubscriptionCheckoutInput): Promise<PaypalSubscriptionCheckout> {
    const body = subscriptionCreateBody(input)
    const record = await this.requestJson<unknown>('/v1/billing/subscriptions', { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'PayPal-Request-Id': input.idempotencyKey, Prefer: 'return=representation' }, body: JSON.stringify(body) }, [200, 201])
    const snapshot = subscriptionSnapshot(record)
    if (snapshot.planId !== input.planId || snapshot.customId !== input.customId) throw new PaypalSubscriptionError('PAYPAL_SUBSCRIPTION_INVALID_RESPONSE', 'checkout identity')
    return { snapshot, ...subscriptionApproval(record, this.apiBaseUrl) }
  }

  async getSubscriptionCheckout(id: string): Promise<PaypalSubscriptionCheckout> {
    subscriptionResourceId(id, 'I')
    const record = await this.requestJson<unknown>(`/v1/billing/subscriptions/${id}?fields=plan`, { method: 'GET' })
    return { snapshot: subscriptionSnapshot(record, id), ...subscriptionApproval(record, this.apiBaseUrl) }
  }

  async getSubscriptionSnapshot(id: string): Promise<PaypalSubscriptionSnapshot> {
    return (await this.getSubscriptionCheckout(id)).snapshot
  }

  async reviseSubscription(input: PaypalSubscriptionRevisionInput): Promise<PaypalSubscriptionRevision> {
    const id = subscriptionResourceId(input.subscriptionId, 'I'), body = subscriptionCreateBody(input)
    const record = await this.requestJson<unknown>(`/v1/billing/subscriptions/${id}/revise`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'PayPal-Request-Id': input.idempotencyKey }, body: JSON.stringify(body) }, [200])
    return subscriptionRevision(record, this.apiBaseUrl)
  }

  async listSubscriptionTransactions(input: PaypalSubscriptionTransactionQuery): Promise<readonly PaypalSubscriptionTransaction[]> {
    const path = subscriptionTransactionPath(input)
    return subscriptionTransactions(await this.requestJson<unknown>(path, { method: 'GET' }))
  }

  async changeSubscriptionState(input: PaypalSubscriptionStateInput): Promise<void> {
    const { path, body } = subscriptionStateRequest(input)
    await this.requestJson<undefined>(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'PayPal-Request-Id': input.idempotencyKey }, body }, [204])
  }

  async fetchCertificate(url: string): Promise<string> {
    const response = await this.send(url, { method: 'GET' }, url)
    if (!response.ok) {
      throw new PaypalApiError(url, response.status, await safeParseBody(response))
    }
    return response.text()
  }

  async requestJson<T>(
    path: string,
    init: RequestInit,
    okStatuses: readonly number[] = [200],
  ): Promise<T> {
    const token = await this.getAccessToken()
    const response = await this.send(`${this.apiBaseUrl}${path}`, {
      ...init,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        ...(init.headers ?? {}),
      },
    }, path)

    if (!okStatuses.includes(response.status)) {
      throw new PaypalApiError(path, response.status, await safeParseBody(response))
    }

    if (response.status === 204) {
      return undefined as T
    }

    return (await response.json()) as T
  }

  /**
   * @openprim/util/outbound-fetch: redirect 'manual' (Workers refuse 'error'); a redirect is a PaypalApiError, never followed with
   * the client secret, the bearer token or for a certificate. Other transport failures rethrow the transport's own error, as before.
   * A request and its answer have 15 seconds.
   */
  private async send(url: string, init: RequestInit, path: string): Promise<Response> {
    try {
      return await fetchInTime(url, init, this.fetchImpl)
    } catch (error) {
      if (isOutboundFetchError(error) && error.code === 'redirect') throw new PaypalApiError(path, error.status ?? 0, null)
      throw isOutboundFetchError(error) && error.cause !== undefined ? error.cause : error
    }
  }

  private async getAccessToken(): Promise<string> {
    const now = Date.now()
    if (this.accessToken && now < this.accessTokenExpiresAt) {
      return this.accessToken
    }

    const response = await this.send(`${this.apiBaseUrl}/v1/oauth2/token`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        Authorization: `Basic ${encodeBasicAuth(`${this.creds.clientId}:${this.creds.clientSecret}`)}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ grant_type: 'client_credentials' }).toString(),
    }, '/v1/oauth2/token')

    const body = (await safeParseBody(response)) as AccessTokenResponse | string
    if (!response.ok) {
      throw new PaypalApiError('/v1/oauth2/token', response.status, body)
    }

    const accessToken =
      typeof body === 'object' && body !== null ? body.access_token : undefined
    if (typeof accessToken !== 'string' || accessToken.trim() === '') {
      throw new PaypalApiError('/v1/oauth2/token', response.status, body)
    }

    const expiresIn =
      typeof body === 'object' && body !== null && typeof body.expires_in === 'number'
        ? body.expires_in
        : 300
    this.accessToken = accessToken
    this.accessTokenExpiresAt = now + Math.max(1, expiresIn - 30) * 1000
    return accessToken
  }
}

async function safeParseBody(response: Response): Promise<unknown> {
  const contentType = response.headers.get('content-type') ?? ''
  if (contentType.includes('application/json')) {
    try {
      return await response.json()
    } catch {
      return null
    }
  }

  try {
    return await response.text()
  } catch {
    return null
  }
}
