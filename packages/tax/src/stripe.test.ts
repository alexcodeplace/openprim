import { describe, expect, it } from 'vitest'
import { calculateTax, isTaxCalculationError, type TaxRequest } from './calculator.js'
import { stripeTax, type StripeTaxOptions } from './stripe.js'

const seattle: TaxRequest = {
  currency: 'USD', priceMode: 'exclusive', date: '2026-12-23',
  shipTo: { country: 'US', state: 'WA', city: 'Seattle', postalCode: '98104', line1: '920 5th Ave' },
  lines: [{ id: 'L1', amountMinor: 1000n, quantity: 2, taxCategory: 'books' }], shipping: { amountMinor: 500n },
}
/** The answer in Stripe's documentation for this address: https://docs.stripe.com/tax/custom */
const breakdown = [
  [65, 'Washington', 'state', '6.5'], [0, 'KING', 'county', null], [22, 'SEATTLE', 'city', '2.2'], [14, 'REGIONAL TRANSIT AUTHORITY', 'district', '1.4'], [2, 'SEATTLE TRANSPORTATION BENEFIT DISTRICT', 'district', '0.15'],
].map(([amount, display_name, level, rate]) => ({
  amount, jurisdiction: { country: 'US', state: 'WA', display_name, level }, sourcing: 'destination', taxable_amount: rate ? 1000 : 0,
  tax_rate_details: rate ? { display_name: level === 'state' ? 'Retail Sales and Use Tax' : 'Local Sales and Use Tax', percentage_decimal: rate, tax_type: 'sales_tax' } : null,
  taxability_reason: rate ? 'standard_rated' : 'not_subject_to_tax',
}))
const notCollecting = [{ amount: 0, jurisdiction: { country: 'US', state: 'WA', display_name: 'Washington', level: 'state' }, tax_rate_details: null, taxability_reason: 'not_collecting', taxable_amount: 0 }]
const calculation = (more: object = {}) => ({
  id: 'taxcalc_1', object: 'tax.calculation', amount_total: 1603, tax_amount_exclusive: 103,
  line_items: { object: 'list', has_more: false, data: [{ id: 'tax_li_1', amount: 1000, amount_tax: 103, quantity: 2, reference: 'L1', tax_behavior: 'exclusive', tax_breakdown: breakdown }] },
  shipping_cost: { amount: 500, amount_tax: 0, tax_behavior: 'exclusive', tax_code: 'txcd_92010001', tax_breakdown: [{ ...breakdown[1], jurisdiction: { country: 'US', state: 'WA', display_name: 'Washington', level: 'state' } }] },
  ...more,
})
interface Call { method: string; path: string; headers: Headers; form: Record<string, string> }
/** Answers in order, and keeps what it was asked. */
function stand(answers: (object | [number, object] | Error)[], options: Partial<StripeTaxOptions> = {}) {
  const calls: Call[] = []
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ method: init.method!, path: url.replace('https://api.stripe.com/v1/tax/', ''), headers: new Headers(init.headers), form: Object.fromEntries(new URLSearchParams(String(init.body ?? ''))) })
    const answer = answers.shift()
    if (answer === undefined) throw new Error('nothing left to answer')
    if (answer instanceof Error) throw answer
    const [status, body] = Array.isArray(answer) ? answer as [number, object] : [200, answer]
    return Response.json(body, { status })
  }) as typeof fetch
  return { calls, tax: stripeTax({ secretKey: 'sk_test_secret', taxCodes: { books: 'txcd_35010000' }, fetchImpl, ...options }) }
}
const failure = (work: Promise<unknown>) => work.then(() => { throw new Error('it did not fail') }, (error: unknown) => {
  if (!isTaxCalculationError(error)) throw error
  return error
})

describe('stripeTax', () => {
  it('asks for the address, the lines and the delivery', async () => {
    const { calls, tax } = stand([calculation()], { shipFrom: { country: 'US', state: 'IL', postalCode: '60540' } })
    await calculateTax(tax.calculate, seattle)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ method: 'POST', path: 'calculations' })
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer sk_test_secret')
    expect(calls[0]!.headers.get('stripe-version')).toBe('2026-04-22.dahlia')
    expect(calls[0]!.form).toMatchObject({
      currency: 'usd', 'customer_details[address_source]': 'shipping', 'customer_details[address][country]': 'US', 'customer_details[address][state]': 'WA',
      'customer_details[address][postal_code]': '98104', 'customer_details[address][city]': 'Seattle', 'customer_details[address][line1]': '920 5th Ave',
      'ship_from_details[address][postal_code]': '60540', 'line_items[0][amount]': '1000', 'line_items[0][quantity]': '2', 'line_items[0][reference]': 'L1',
      'line_items[0][tax_behavior]': 'exclusive', 'line_items[0][tax_code]': 'txcd_35010000', 'shipping_cost[amount]': '500', 'shipping_cost[tax_behavior]': 'exclusive',
    })
  })

  it('returns the tax of each line with every authority it goes to', async () => {
    const result = await calculateTax(stand([calculation()]).tax.calculate, seattle)
    expect(result.calculationRef).toBe('taxcalc_1')
    expect(result.lines[0]).toMatchObject({ id: 'L1', netMinor: 1000n, taxMinor: 103n })
    expect(result.lines[0]!.evidence.map((each) => [each.jurisdiction, each.percent, each.taxMinor, each.reason])).toEqual([
      ['US-WA', '6.5', '65', null], ['US-WA KING', '0', '0', 'not_subject_to_tax'], ['US-WA SEATTLE', '2.2', '22', null],
      ['US-WA REGIONAL TRANSIT AUTHORITY', '1.4', '14', null], ['US-WA SEATTLE TRANSPORTATION BENEFIT DISTRICT', '0.15', '2', null],
    ])
    expect(result.lines[0]!.evidence[0]).toMatchObject({ name: 'Retail Sales and Use Tax', ruleRef: 'taxcalc_1' })
    expect(result.shipping).toMatchObject({ netMinor: 500n, taxMinor: 0n, evidence: [{ reason: 'not_subject_to_tax' }] })
  })

  it('takes the tax out of a price that has it in', async () => {
    const answer = calculation({ amount_total: 10000, shipping_cost: { amount: 0, amount_tax: 0, tax_breakdown: [] }, line_items: { data: [{ id: 'x', amount: 10000, amount_tax: 1870, reference: 'L1',
      tax_breakdown: [{ amount: 1870, jurisdiction: { country: 'IE', state: null, display_name: 'Ireland', level: 'country' }, tax_rate_details: { display_name: 'VAT', percentage_decimal: '23.0', tax_type: 'vat' }, taxability_reason: 'standard_rated' }] }] } })
    const result = await calculateTax(stand([answer]).tax.calculate, { ...seattle, currency: 'EUR', priceMode: 'inclusive', shipTo: { country: 'IE' }, lines: [{ id: 'L1', amountMinor: 10000n, quantity: 1 }], shipping: null })
    expect(result.lines[0]).toMatchObject({ netMinor: 8130n, taxMinor: 1870n, evidence: [{ jurisdiction: 'IE', percent: '23.0' }] })
    expect(result.shipping).toBeNull()
  })

  it('says why Stripe collected nothing', async () => {
    const nothing = (tax_breakdown: unknown) => calculation({ amount_total: 1500, tax_breakdown, line_items: { data: [{ id: 'x', amount: 1000, amount_tax: 0, reference: 'L1', tax_breakdown: notCollecting }] },
      shipping_cost: { amount: 500, amount_tax: 0, tax_breakdown: null } })
    // The summary of the sale has the reason when a line or the delivery has none.
    const summary = [{ amount: 0, inclusive: false, tax_rate_details: { country: 'US', state: 'WA', percentage_decimal: '0.0', tax_type: 'sales_tax' }, taxability_reason: 'not_collecting', taxable_amount: 0 }]
    const result = await calculateTax(stand([nothing(summary)]).tax.calculate, seattle)
    expect(result.lines[0]!.evidence).toMatchObject([{ jurisdiction: 'US-WA', taxMinor: '0', reason: 'not_collecting' }])
    expect(result.shipping!.evidence).toMatchObject([{ jurisdiction: 'US-WA', reason: 'not_collecting' }])
    for (const silent of [[], undefined]) {
      expect(await failure(calculateTax(stand([nothing(silent)]).tax.calculate, seattle))).toMatchObject({ code: 'TAX_INVALID_RESULT', retryable: false })
    }
  })

  it('gives evidence that can be saved as JSON', async () => {
    const { lines } = await calculateTax(stand([calculation()]).tax.calculate, seattle)
    expect(JSON.parse(JSON.stringify(lines[0]!.evidence))).toEqual(lines[0]!.evidence)
  })

  it('keeps the fee that Colorado has on a delivery, also when delivery is free', async () => {
    const { calls, tax } = stand([calculation({ amount_total: 1134, shipping_cost: { amount: 0, amount_tax: 31, tax_breakdown: null } })])
    const result = await calculateTax(tax.calculate, { ...seattle, shipping: null })
    expect(calls[0]!.form['shipping_cost[amount]']).toBe('0')
    expect(result.shipping).toMatchObject({ netMinor: 0n, taxMinor: 31n })
  })

  it.each<[string, object | [number, object] | Error]>([
    ['there is no answer', new Error('connect ECONNREFUSED')],
    ['the server fails', [500, { error: { message: 'boom' } }]],
    ['there are too many requests', [429, { error: { code: 'rate_limit' } }]],
    ['the answer is about other amounts', calculation({ line_items: { data: [{ id: 'x', amount: 999, amount_tax: 103, reference: 'L1' }] } })],
    ['a line is missing', calculation({ line_items: { data: [] } })],
    ['the answer does not add up', calculation({ amount_total: 1604 })],
  ])('fails so that the buyer can try again when %s', async (_, answer) => {
    const { calls, tax } = stand([answer])
    expect(await failure(calculateTax(tax.calculate, seattle))).toMatchObject({ code: 'TAX_UNAVAILABLE', retryable: true })
    expect(calls).toHaveLength(1)
  })

  it('stops waiting', async () => {
    const never = ((_url: string, init: RequestInit) => new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))) as typeof fetch
    expect(await failure(calculateTax(stripeTax({ secretKey: 'sk', fetchImpl: never, timeoutMs: 20 }).calculate, { ...seattle, lines: [{ id: 'L1', amountMinor: 1n, quantity: 1 }] })))
      .toMatchObject({ code: 'TAX_UNAVAILABLE' })
  })

  it('tells a wrong address from a wrong setup, and never shows the key', async () => {
    const place = [400, { error: { code: 'customer_tax_location_invalid', param: 'customer_details[address]', type: 'invalid_request_error', message: 'We could not determine the location.' } }] as [number, object]
    expect(await failure(calculateTax(stand([place]).tax.calculate, seattle))).toMatchObject({ code: 'TAX_ADDRESS_INVALID', retryable: false, context: { providerCode: 'customer_tax_location_invalid' } })
    const setup = [400, { error: { param: 'line_items[0][tax_code]', message: 'Invalid tax code' } }] as [number, object]
    expect(await failure(calculateTax(stand([setup]).tax.calculate, seattle))).toMatchObject({ code: 'TAX_PROVIDER_REJECTED', message: 'Stripe Tax refused the request: Invalid tax code' })
    const key = await failure(calculateTax(stand([[401, { error: { message: 'Invalid API Key provided: sk_test_secret' } }]]).tax.calculate, seattle))
    expect(key.code).toBe('TAX_PROVIDER_REJECTED')
    expect(JSON.stringify([key.message, key.context])).not.toContain('secret')
  })

  it('does not ask for a category that has no tax code', async () => {
    const { calls, tax } = stand([])
    expect(await failure(calculateTax(tax.calculate, { ...seattle, lines: [{ ...seattle.lines[0]!, taxCategory: 'food' }] }))).toMatchObject({ code: 'TAX_CATEGORY_UNKNOWN' })
    expect(await failure(calculateTax(tax.calculate, { ...seattle, lines: [{ ...seattle.lines[0]!, taxCategory: 'constructor' }] }))).toMatchObject({ code: 'TAX_CATEGORY_UNKNOWN' })
    expect(calls).toHaveLength(0)
  })

  it('reports a sale once', async () => {
    const { calls, tax } = stand([{ id: 'tax_1' }, { id: 'tax_1' }])
    for (const _ of [1, 2]) expect(await tax.record({ calculationRef: 'taxcalc_1', orderRef: 'order-1' })).toEqual({ transactionRef: 'tax_1' })
    expect(calls[0]).toMatchObject({ path: 'transactions/create_from_calculation', form: { calculation: 'taxcalc_1', reference: 'order-1' } })
    expect(new Set(calls.map((call) => call.headers.get('idempotency-key')))).toEqual(new Set(['tax-record:order-1']))
  })

  it('reports a refund with the lines Stripe knows, with tax in the price or not', async () => {
    const lines = { data: [{ id: 'tax_li_1', reference: 'L1', tax_behavior: 'exclusive' }], has_more: true }
    const more = { data: [{ id: 'tax_li_2', reference: 'L2', tax_behavior: 'inclusive' }], has_more: false }
    const { calls, tax } = stand([{ shipping_cost: { tax_behavior: 'inclusive' } }, lines, more, { id: 'tax_2' }])
    expect(await tax.reverse({
      transactionRef: 'tax_1', refundRef: 'refund-1', shipping: { netMinor: 420n, taxMinor: 80n },
      lines: [{ id: 'L1', netMinor: 500n, taxMinor: 51n }, { id: 'L2', netMinor: 1000n, taxMinor: 190n }, { id: 'L3', netMinor: 0n, taxMinor: 0n }],
    })).toEqual({ reversalRef: 'tax_2' })
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual(['GET transactions/tax_1', 'GET transactions/tax_1/line_items?limit=100',
      'GET transactions/tax_1/line_items?limit=100&starting_after=tax_li_1', 'POST transactions/create_reversal'])
    expect(calls[3]!.headers.get('idempotency-key')).toBe('tax-reverse:refund-1')
    expect(calls[3]!.form).toEqual({
      mode: 'partial', original_transaction: 'tax_1', reference: 'refund-1',
      'line_items[0][original_line_item]': 'tax_li_1', 'line_items[0][reference]': 'L1', 'line_items[0][amount]': '-500', 'line_items[0][amount_tax]': '-51',
      'line_items[1][original_line_item]': 'tax_li_2', 'line_items[1][reference]': 'L2', 'line_items[1][amount]': '-1190', 'line_items[1][amount_tax]': '-190',
      'shipping_cost[amount]': '-500', 'shipping_cost[amount_tax]': '-80',
    })
  })

  it('does not report a refund of nothing, or of a line that was not sold', async () => {
    const { calls, tax } = stand([{ data: [], has_more: false }])
    expect(await failure(tax.reverse({ transactionRef: 'tax_1', refundRef: 'r', lines: [] }))).toMatchObject({ code: 'TAX_INVALID_INPUT' })
    expect(calls).toHaveLength(0)
    expect(await failure(tax.reverse({ transactionRef: 'tax_1', refundRef: 'r', lines: [{ id: 'L9', netMinor: 1n, taxMinor: 0n }] }))).toMatchObject({ code: 'TAX_INVALID_INPUT', message: 'the sale has no line L9' })
  })
})
