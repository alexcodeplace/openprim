import { TaxCalculationError, type TaxAddress, type TaxCalculator, type TaxedAmount, type TaxEvidence, type TaxRequest } from './calculator.js'

export interface StripeTaxOptions {
  secretKey: string
  /** Your categories and Stripe's tax codes for them, such as `{ books: 'txcd_35010000' }`. */
  taxCodes?: Readonly<Record<string, string>> | undefined
  /** Set it when you send goods from somewhere else than your head office. */
  shipFrom?: TaxAddress | undefined
  apiVersion?: string | undefined
  /** How long to wait for Stripe. 10 seconds without it. */
  timeoutMs?: number | undefined
  fetchImpl?: typeof fetch | undefined
}
export interface StripeTaxReversal {
  /** What `record` returned for the sale. */
  transactionRef: string
  /** Your ID of the refund. The same ID never counts twice. */
  refundRef: string
  /** What went back on each line, without tax and the tax. `splitRefund` works it out. */
  lines: readonly { id: string; netMinor: bigint; taxMinor: bigint }[]
  shipping?: { netMinor: bigint; taxMinor: bigint } | null | undefined
}
export interface StripeTax {
  calculate: TaxCalculator
  /**
   * Reports the sale to Stripe Tax after the payment, whoever took it. Save `transactionRef` with the order: a refund needs it.
   * Repeating the call within a day returns the same one. Later Stripe refuses, so a sale is never reported twice. A
   * calculation can be used for 90 days.
   */
  record(sale: { calculationRef: string; orderRef: string }): Promise<{ transactionRef: string }>
  /** Reports a refund, of a part or of everything. Stripe takes up to 30 of them for one sale. */
  reverse(refund: StripeTaxReversal): Promise<{ reversalRef: string }>
}

type Json = Record<string, unknown>
interface StripeBreakdown {
  amount: number
  jurisdiction?: { country?: string | null; state?: string | null; display_name?: string | null; level?: string | null } | null
  tax_rate_details?: { display_name?: string | null; percentage_decimal?: string | null; tax_type?: string | null; country?: string | null; state?: string | null } | null
  taxability_reason?: string | null
}
interface StripeAmount { amount: number; amount_tax: number; tax_behavior?: string; tax_breakdown?: StripeBreakdown[] | null }
interface StripeLine extends StripeAmount { id: string; reference: string }
interface StripeList { data: StripeLine[]; has_more: boolean }

/** The one billing uses too. */
const API_VERSION = '2026-04-22.dahlia'
const MAX_LINES = 100

const unavailable = (detail: string, cause?: unknown) =>
  new TaxCalculationError('TAX_UNAVAILABLE', `Stripe Tax is not available: ${detail}`, { provider: 'stripe' }, cause === undefined ? undefined : { cause })
const minor = (value: unknown): bigint => {
  if (!Number.isSafeInteger(value)) throw unavailable('an amount is missing in its answer')
  return BigInt(value as number)
}
const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null)

/** Turns Stripe's refusal into an error. Its message can be about the address, so it is passed on; the key never is. */
function refusal(status: number, body: Json | null): TaxCalculationError {
  const error = (body?.error ?? {}) as Json
  const code = text(error.code), param = text(error.param)
  const context = { provider: 'stripe', providerCode: code, param, status: String(status) }
  if (code === 'customer_tax_location_invalid' || code === 'postal_code_invalid' || param?.startsWith('customer_details[address]')) {
    return new TaxCalculationError('TAX_ADDRESS_INVALID', 'Stripe Tax cannot place this address', context)
  }
  const detail = status === 401 || status === 403 ? 'the key is not accepted' : text(error.message) ?? `status ${status}`
  return new TaxCalculationError('TAX_PROVIDER_REJECTED', `Stripe Tax refused the request: ${detail}`, context)
}

function putAddress(form: URLSearchParams, prefix: string, address: TaxAddress): void {
  const fields = { country: address.country, state: address.state, postal_code: address.postalCode, city: address.city, line1: address.line1 }
  for (const [name, value] of Object.entries(fields)) if (value) form.set(`${prefix}[address][${name}]`, value)
}

/**
 * Stripe Tax for any checkout, through its Tax Calculations and Transactions APIs. It needs a Stripe account with your tax
 * registrations, and works whoever takes the payment.
 *
 * Where you have no registration, Stripe answers zero. The evidence then has the `reason` `not_collecting`.
 */
export function stripeTax(options: StripeTaxOptions): StripeTax {
  const { secretKey, taxCodes = {}, shipFrom, apiVersion = API_VERSION, timeoutMs = 10_000 } = options

  async function call(path: string, form?: URLSearchParams, idempotencyKey?: string): Promise<Json> {
    let status: number, body: Json | null
    try {
      const response = await (options.fetchImpl ?? fetch)(`https://api.stripe.com/v1/tax/${path}`, {
        method: form ? 'POST' : 'GET',
        headers: {
          Authorization: `Bearer ${secretKey}`, 'Stripe-Version': apiVersion,
          ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
          ...(idempotencyKey === undefined ? {} : { 'Idempotency-Key': idempotencyKey }),
        },
        ...(form ? { body: form.toString() } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      })
      status = response.status
      body = await response.json().catch(() => null) as Json | null
    } catch (error) {
      throw unavailable('no answer', error)
    }
    // 409 is a request with the same key that is still running.
    if (status === 409 || status === 429 || status >= 500) throw unavailable(`status ${status}`)
    if (status >= 400) throw refusal(status, body)
    if (!body) throw unavailable('its answer cannot be read')
    return body
  }

  const codeFor = (category: string | null | undefined): string | undefined => {
    if (category === null || category === undefined) return undefined
    const code = Object.hasOwn(taxCodes, category) ? taxCodes[category] : category.startsWith('txcd_') ? category : undefined
    if (code === undefined) throw new TaxCalculationError('TAX_CATEGORY_UNKNOWN', `no Stripe tax code for the category ${category}`, { category })
    return code
  }

  /** `summary` is the breakdown of the whole sale, which Stripe always gives. It explains a zero that the line itself does not. */
  const evidenceOf = (taxed: StripeAmount, summary: StripeBreakdown[], ruleRef: string, shipTo: TaxAddress): TaxEvidence[] => {
    const nothing = taxed.amount > 0 && taxed.amount_tax === 0
    const breakdown = taxed.tax_breakdown?.length ? taxed.tax_breakdown : nothing ? summary.filter((each) => each.amount === 0) : []
    if (nothing && breakdown.length === 0) throw new TaxCalculationError('TAX_INVALID_RESULT', 'Stripe Tax collected nothing and did not say why', { provider: 'stripe' })
    const found = breakdown.map((each): TaxEvidence => {
      const { country = each.tax_rate_details?.country, state = each.tax_rate_details?.state, display_name: place, level } = each.jurisdiction ?? {}
      const reason = text(each.taxability_reason)
      return {
        jurisdiction: [[country ?? shipTo.country, state].filter(Boolean).join('-'), level === 'country' || level === 'state' ? null : place].filter(Boolean).join(' '),
        ruleRef, name: text(each.tax_rate_details?.display_name) ?? text(each.tax_rate_details?.tax_type),
        percent: text(each.tax_rate_details?.percentage_decimal) ?? '0', taxMinor: String(minor(each.amount)), reason: reason === 'standard_rated' ? null : reason,
      }
    })
    return found.length > 0 ? found : [{ jurisdiction: shipTo.country, ruleRef, name: null, percent: '0', taxMinor: String(minor(taxed.amount_tax)), reason: null }]
  }

  const calculate = async (request: TaxRequest) => {
    if (request.lines.length > MAX_LINES) throw new TaxCalculationError('TAX_INVALID_INPUT', `Stripe Tax takes up to ${MAX_LINES} lines`, { field: 'lines' })
    const form = new URLSearchParams({ currency: request.currency.toLowerCase(), 'customer_details[address_source]': 'shipping' })
    putAddress(form, 'customer_details', request.shipTo)
    if (shipFrom) putAddress(form, 'ship_from_details', shipFrom)
    const put = (prefix: string, amount: bigint, category: string | null | undefined) => {
      form.set(`${prefix}[amount]`, String(amount))
      form.set(`${prefix}[tax_behavior]`, request.priceMode)
      const code = codeFor(category)
      if (code !== undefined) form.set(`${prefix}[tax_code]`, code)
    }
    request.lines.forEach((line, index) => {
      put(`line_items[${index}]`, line.amountMinor, line.taxCategory)
      form.set(`line_items[${index}][quantity]`, String(line.quantity))
      form.set(`line_items[${index}][reference]`, line.id)
    })
    // Sent when delivery is free too: two states have a fee on the delivery itself.
    put('shipping_cost', request.shipping?.amountMinor ?? 0n, request.shipping?.taxCategory)
    form.append('expand[]', 'line_items.data.tax_breakdown')
    form.append('expand[]', 'shipping_cost.tax_breakdown')

    const answer = await call('calculations', form)
    const calculationRef = text(answer.id)
    if (calculationRef === null) throw unavailable('its answer has no ID')
    const summary = Array.isArray(answer.tax_breakdown) ? answer.tax_breakdown as StripeBreakdown[] : []
    const taxed = (from: StripeAmount | null | undefined, amount: bigint): TaxedAmount => {
      if (!from || minor(from.amount) !== amount) throw unavailable('its answer is about other amounts')
      const taxMinor = minor(from.amount_tax)
      return { netMinor: request.priceMode === 'inclusive' ? amount - taxMinor : amount, taxMinor, evidence: evidenceOf(from, summary, calculationRef, request.shipTo) }
    }
    const items = (answer.line_items as StripeList | null | undefined)?.data ?? []
    const lines = request.lines.map((line) => ({ id: line.id, ...taxed(items.find((item) => item.reference === line.id), line.amountMinor) }))
    const delivery = taxed(answer.shipping_cost as StripeAmount | null, request.shipping?.amountMinor ?? 0n)
    const total = [...lines, delivery].reduce((sum, each) => sum + each.netMinor + each.taxMinor, 0n)
    if (total !== minor(answer.amount_total)) throw unavailable('its answer does not add up')
    return { lines, shipping: request.shipping === null && delivery.taxMinor === 0n ? null : delivery, calculationRef }
  }

  return {
    calculate,

    async record({ calculationRef, orderRef }) {
      const answer = await call('transactions/create_from_calculation', new URLSearchParams({ calculation: calculationRef, reference: orderRef }), `tax-record:${orderRef}`)
      const transactionRef = text(answer.id)
      if (transactionRef === null) throw unavailable('its answer has no ID')
      return { transactionRef }
    },

    async reverse({ transactionRef, refundRef, lines, shipping }) {
      const parts = lines.filter((line) => line.netMinor + line.taxMinor > 0n)
      const delivery = shipping && shipping.netMinor + shipping.taxMinor > 0n ? shipping : null
      if (parts.length === 0 && !delivery) throw new TaxCalculationError('TAX_INVALID_INPUT', 'nothing to reverse', { field: 'lines' })
      const transaction = encodeURIComponent(transactionRef)
      const sold = delivery ? await call(`transactions/${transaction}`) : null
      const items: StripeLine[] = []
      while (parts.length > 0) {
        const last = items.at(-1)?.id
        const page = await call(`transactions/${transaction}/line_items?limit=100${last === undefined ? '' : `&starting_after=${encodeURIComponent(last)}`}`) as unknown as StripeList
        if (!Array.isArray(page.data)) throw unavailable('its answer has no lines')
        items.push(...page.data)
        if (!page.has_more || page.data.length === 0) break
      }
      // Always a partial reversal: a full one does not take off what was reversed before.
      const form = new URLSearchParams({ mode: 'partial', original_transaction: transactionRef, reference: refundRef })
      const put = (prefix: string, part: { netMinor: bigint; taxMinor: bigint }, behavior: unknown) => {
        form.set(`${prefix}[amount]`, String(-(behavior === 'inclusive' ? part.netMinor + part.taxMinor : part.netMinor)))
        form.set(`${prefix}[amount_tax]`, String(-part.taxMinor))
      }
      parts.forEach((part, index) => {
        const item = items.find((each) => each.reference === part.id)
        if (!item) throw new TaxCalculationError('TAX_INVALID_INPUT', `the sale has no line ${part.id}`, { field: 'lines' })
        put(`line_items[${index}]`, part, item.tax_behavior)
        form.set(`line_items[${index}][original_line_item]`, item.id)
        form.set(`line_items[${index}][reference]`, part.id)
      })
      if (delivery) put('shipping_cost', delivery, (sold?.shipping_cost as StripeAmount | null | undefined)?.tax_behavior)
      const answer = await call('transactions/create_reversal', form, `tax-reverse:${refundRef}`)
      const reversalRef = text(answer.id)
      if (reversalRef === null) throw unavailable('its answer has no ID')
      return { reversalRef }
    },
  }
}
