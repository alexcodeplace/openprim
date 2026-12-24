import { assertPaypalPayout, payoutFetch, readPaypalPayout, submitPaypalPayout } from './payouts.js'
import type { PayoutOutcome, PayoutProvider, PayoutRequest } from '../payouts.js'
import { type PaypalSubscriptionStateInput, subscriptionFetch, subscriptionRequest, type PaypalSubscriptionCheckoutInput, type PaypalSubscriptionCheckout, type PaypalSubscriptionSnapshot, type PaypalSubscriptionRevisionInput, type PaypalSubscriptionRevision, type PaypalSubscriptionTransactionQuery, type PaypalSubscriptionTransaction } from './subscription-management.js'
import {
  idempotencyKey,
  type ChargeRequest,
  type ChargeResult,
  type PaymentProvider,
  type ProviderEvent,
  RefundFailedError,
  type RefundRequest,
  type RefundReconciliationRequest,
  type RefundReconciliationResult,
  type RefundResult,
} from '../index.js'
import type { SubscriptionProvider } from '../subscriptions/index.js'
import type { CreateSubscriptionInput, Subscription } from '../subscriptions/index.js'
import { PaypalClient } from './client.js'
import { captureApprovedOrder, readCapturedOrder, type PaypalCaptureReading, type PaypalCaptureRequest, type PaypalCaptureResult } from './order-capture.js'
import {
  extractApproveUrl,
  extractCaptureId,
  extractSettledCapture,
  normalizeMinorUnits,
  parsePositivePaypalMoney,
  PaypalApiError,
  type PaypalChargeRequest,
  type PaypalCreds,
  PaypalPayloadError,
  type PaypalRefund,
} from './types.js'
import { parsePaypalWebhook, readRefundedMoney, saleRefundKey } from './webhook.js'

export class PaypalProvider implements PaymentProvider, SubscriptionProvider, PayoutProvider {
  readonly provider = 'paypal'
  readonly emitsInvoiceOnCharge = false
  private readonly client: PaypalClient
  private subscriptionClient: PaypalClient | undefined
  private outgoingClient: PaypalClient | undefined

  constructor(private readonly creds: PaypalCreds) {
    this.client = new PaypalClient(creds)
  }

  private payoutClient(): PaypalClient {
    const base = this.creds.apiBaseUrl ?? 'https://api-m.paypal.com'
    return this.outgoingClient ??= new PaypalClient({ ...this.creds, fetch: payoutFetch(base, this.creds.fetch ?? fetch) })
  }

  checkPayout(input: PayoutRequest): void {
    assertPaypalPayout(input)
  }

  submitPayout(input: PayoutRequest): Promise<PayoutOutcome> {
    return submitPaypalPayout(this.payoutClient(), input)
  }

  readPayout(input: PayoutRequest, providerRef: string): Promise<PayoutOutcome> {
    return readPaypalPayout(this.payoutClient(), input, providerRef)
  }

  private managementClient(): PaypalClient {
    if (!this.subscriptionClient) {
      const base = this.creds.apiBaseUrl ?? 'https://api-m.paypal.com'
      this.subscriptionClient = new PaypalClient({ ...this.creds, fetch: subscriptionFetch(base, this.creds.fetch ?? fetch) })
    }
    return this.subscriptionClient
  }

  changeSubscriptionState(input: PaypalSubscriptionStateInput): Promise<void> {
    return subscriptionRequest(() => this.managementClient().changeSubscriptionState(input))
  }

  createSubscriptionCheckout(input: PaypalSubscriptionCheckoutInput): Promise<PaypalSubscriptionCheckout> {
    return subscriptionRequest(() => this.managementClient().createSubscriptionCheckout(input))
  }

  getSubscriptionCheckout(id: string): Promise<PaypalSubscriptionCheckout> {
    return subscriptionRequest(() => this.managementClient().getSubscriptionCheckout(id))
  }

  getSubscriptionSnapshot(id: string): Promise<PaypalSubscriptionSnapshot> {
    return subscriptionRequest(() => this.managementClient().getSubscriptionSnapshot(id))
  }

  reviseSubscription(input: PaypalSubscriptionRevisionInput): Promise<PaypalSubscriptionRevision> {
    return subscriptionRequest(() => this.managementClient().reviseSubscription(input))
  }

  listSubscriptionTransactions(input: PaypalSubscriptionTransactionQuery): Promise<readonly PaypalSubscriptionTransaction[]> {
    return subscriptionRequest(() => this.managementClient().listSubscriptionTransactions(input))
  }

  /**
   * Creates the order. Send the buyer to `clientSecret`, the approval page at PayPal, and call `captureOrder` afterwards:
   * the approval alone moves no money. Set `paypal.returnUrl` and `paypal.cancelUrl` so that the buyer comes back.
   */
  async charge(req: PaypalChargeRequest): Promise<ChargeResult> {
    const order = await this.client.createOrder(req)
    const orderId =
      typeof order.id === 'string' && order.id.trim() !== '' ? order.id : req.chargeKey
    const settledCapture = extractSettledCapture(order)
    if (settledCapture) {
      return {
        kind: 'settled',
        chargeKey: req.chargeKey,
        providerRef: settledCapture.captureId,
        amount: normalizeMinorUnits(settledCapture.amountMinor),
        currency: settledCapture.currency,
      }
    }

    const approvalUrl = extractApproveUrl(order)
    if (!approvalUrl) {
      throw new PaypalPayloadError('PayPal order requires payer approval but no approve link was returned')
    }

    return {
      kind: 'requires_client_action',
      chargeKey: req.chargeKey,
      providerRef: orderId,
      clientSecret: approvalUrl,
    }
  }

  /**
   * Takes the money of an order that `charge` made and the buyer approved. Pass the `providerRef` you saved from `charge`.
   * Call it from the return page and on the webhooks that `paypalOrderId` recognizes, as often as needed: PayPal captures an
   * order once, and a repeated call returns that payment.
   * - `settled`: the money is taken, and its amount and currency are the ones asked for. `providerRef` is the capture ID,
   *   the `providerChargeId` of a refund. `refundedAmount` is set when a part was refunded since.
   * - `refunded`: the buyer paid and got all of it back.
   * - `requires_client_action`: the buyer has not approved, or has to choose another way to pay. Send them to `clientSecret`.
   * - `pending`: PayPal holds the payment, or its answer was lost. Call again later.
   *
   * It throws `ChargeFailedError` when this order cannot be paid any more: PayPal refused the payment for good, cancelled or
   * forgot the order, or the order has another amount. Charge again with a new `chargeKey`, and keep the old one: if PayPal
   * still reports a capture for it, `readCapture` tells you about the money. It throws `PaypalPayloadError` when the order
   * belongs to another charge or the captured amount is not the one asked for, and `PaypalApiError` for any other answer.
   */
  captureOrder(req: PaypalCaptureRequest): Promise<PaypalCaptureResult> {
    return captureApprovedOrder(this.client, req, this.creds.merchantId)
  }

  /**
   * Tells what PayPal has taken for an order, and takes nothing itself: `settled`, `refunded` or `pending` as in
   * `captureOrder`, or null when it has taken nothing so far. Use it for an order that you do not want paid any more.
   */
  readCapture(req: PaypalCaptureRequest): Promise<PaypalCaptureReading> {
    return readCapturedOrder(this.client, req, this.creds.merchantId)
  }

  async refund(req: RefundRequest): Promise<RefundResult> {
    const refund = await this.client.refundCapture(req).catch((error: unknown) => this.refusedRefund(req, error))
    const refused = refund.status === 'DENIED' || refund.status === 'FAILED' || refund.status === 'CANCELLED'
    // An unknown status may still move money.
    if (!refund.status || (refund.status !== 'COMPLETED' && !refused)) {
      return { kind: 'pending' }
    }

    const refundId = refund.id?.trim()
    if (!refundId) throw new PaypalPayloadError('PayPal refund response has no refund ID')
    // Completed, but the amount could not be read: reconcileRefund confirms it later.
    if (refund.status === 'COMPLETED' && !refund.amount) return { kind: 'pending' }
    if (refused) {
      throw new RefundFailedError({
        chargeKey: req.chargeKey,
        providerRef: refundId,
        status: refund.status,
      })
    }
    const { amountMinor, currency } = parsePositivePaypalMoney(refund.amount)
    const amount = normalizeMinorUnits(amountMinor)

    return {
      kind: 'refunded',
      refundKey: req.refundKey,
      chargeKey: req.chargeKey,
      providerRef: refundId,
      amount,
      currency,
    }
  }

  /** PayPal answers 422 when it did nothing. Unless an earlier request made the refund, this one is over. */
  private async refusedRefund(req: RefundRequest, error: unknown): Promise<PaypalRefund> {
    if (!(error instanceof PaypalApiError) || error.status !== 422) throw error
    const captureId = extractCaptureId(req)
    const made = await this.client.listRefunds(captureId, req.refundKey).catch(() => null)
    if (!made) throw error
    if (made[0]) return made[0]
    const issue = (error.body as { details?: Array<{ issue?: unknown }> } | null)?.details?.[0]?.issue
    throw new RefundFailedError({ chargeKey: req.chargeKey, providerRef: captureId, status: String(issue ?? error.status) })
  }

  /** Looks up the refund made under `refundKey`. It only reads, and finds refunds sent by version 0.2.0 or later. */
  async reconcileRefund(
    req: RefundReconciliationRequest,
  ): Promise<RefundReconciliationResult> {
    if (req.amountMinor <= 0n || req.amountMinor > BigInt(Number.MAX_SAFE_INTEGER)) {
      return { kind: 'definite_failure', code: 'INVALID_AMOUNT' }
    }

    try {
      const refund = await this.client.findRefund(req.providerChargeId, req.refundKey)
      // No evidence is not proof of failure, so it never permits another refund.
      if (!refund) return { kind: 'pending_or_unknown' }
      const { amountMinor, currency } = parsePositivePaypalMoney(refund.amount)
      if (refund.status === 'PENDING') {
        return { kind: 'pending_or_unknown' }
      }
      if (refund.status === 'DENIED' || refund.status === 'FAILED' || refund.status === 'CANCELLED') {
        return { kind: 'definite_failure', code: refund.status }
      }
      if (refund.status !== 'COMPLETED' || !refund.id?.trim()) return { kind: 'pending_or_unknown' }
      if (amountMinor !== req.amountMinor || currency !== req.currency) {
        return { kind: 'pending_or_unknown' }
      }
      return {
        kind: 'confirmed',
        providerRefundId: refund.id.trim(),
        amountMinor,
        currency,
      }
    } catch {
      return { kind: 'pending_or_unknown' }
    }
  }

  /** @deprecated It SENDS a refund, whatever its name says. Call `refundSale`, once per refund. */
  async reconcileSaleRefund(req: RefundReconciliationRequest): Promise<RefundReconciliationResult> {
    return this.refundSale(req)
  }

  /**
   * Sends a refund of a recurring payment (PAYMENT.SALE.COMPLETED), never of a capture. PayPal repeats its answer for the same
   * `refundKey` only while it remembers the key, so do not call this again to find out what happened to a refund. Book it under
   * the `refundKey` of the result: the webhook reports the refund under the same one.
   */
  async refundSale(req: RefundReconciliationRequest): Promise<RefundReconciliationResult> {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(req.providerChargeId) || !/^[A-Za-z0-9._:-]{1,38}$/.test(req.refundKey)
      || !['USD', 'EUR', 'GBP', 'ILS', 'AUD', 'CAD'].includes(req.currency)
      || req.amountMinor <= 0n || req.amountMinor > BigInt(Number.MAX_SAFE_INTEGER))
      return { kind: 'definite_failure', code: 'INVALID_INPUT' }
    try {
      const refund = await this.client.refundSale(req)
      const state = refund.state ?? refund.status
      if (state === 'pending' || state === 'PENDING') return { kind: 'pending_or_unknown' }
      if (state === 'failed' || state === 'FAILED' || state === 'denied' || state === 'DENIED')
        return { kind: 'definite_failure', code: state.toUpperCase() }
      if (state !== 'completed' && state !== 'COMPLETED') return { kind: 'pending_or_unknown' }
      const { amountMinor, currency } = readRefundedMoney(refund.amount)
      if (amountMinor !== req.amountMinor || currency !== req.currency || !refund.id?.trim()
        || (refund.sale_id !== undefined && refund.sale_id !== req.providerChargeId))
        return { kind: 'pending_or_unknown' }
      return { kind: 'confirmed', providerRefundId: refund.id, amountMinor, currency, refundKey: saleRefundKey(req.providerChargeId, refund.id) }
    } catch {
      return { kind: 'pending_or_unknown' }
    }
  }

  async parseWebhook(raw: string, headers: Headers): Promise<ProviderEvent>
  async parseWebhook(headers: Headers, raw: string): Promise<ProviderEvent>
  async parseWebhook(
    rawOrHeaders: string | Headers,
    headersOrRaw: string | Headers,
  ): Promise<ProviderEvent> {
    const rawBody = typeof rawOrHeaders === 'string' ? rawOrHeaders : headersOrRaw
    const headers = rawOrHeaders instanceof Headers ? rawOrHeaders : headersOrRaw
    if (typeof rawBody !== 'string' || !(headers instanceof Headers)) {
      throw new PaypalPayloadError('PayPal parseWebhook requires a raw body string and Headers')
    }
    return parsePaypalWebhook(this.client, this.creds.webhookId, rawBody, headers)
  }

  async createSubscription(input: CreateSubscriptionInput): Promise<Subscription> {
    return this.client.createSubscription(input)
  }

  async cancelSubscription(id: string): Promise<void> {
    await this.client.cancelSubscription(id)
  }

  async getSubscription(id: string): Promise<Subscription> {
    return this.client.getSubscription(id)
  }
}

export { refundReference as paypalRefundReference } from './client.js'
export { paypalEventRefund } from './order-capture.js'
export { paypalCaptureId, paypalOrderId } from './webhook.js'
export type { PaypalCaptureReading, PaypalCaptureRequest, PaypalCaptureResult, PaypalListedRefund } from './order-capture.js'
export type {
  PaypalCapture,
  PaypalCaptureRecord,
  PaypalChargeExtras,
  PaypalChargeRequest,
  PaypalCreds,
  PaypalLink,
  PaypalMoney,
  PaypalOrder,
  PaypalRefund,
  PaypalSubscriptionRecord,
  PaypalWebhookEvent,
  PaypalWebhookHeaders,
} from './types.js'
export { PaypalApiError, PaypalPayloadError } from './types.js'

export { PaypalSubscriptionError, isPaypalSubscriptionError } from './subscription-management.js'
export type { PaypalSubscriptionStateInput, PaypalSubscriptionErrorCode, PaypalRecurringPrice, PaypalSubscriptionCheckoutInput, PaypalSubscriptionRevisionInput, PaypalSubscriptionMoney, PaypalSubscriptionSnapshot, PaypalSubscriptionCheckout, PaypalSubscriptionRevision, PaypalSubscriptionTransaction, PaypalSubscriptionTransactionQuery } from './subscription-management.js'
