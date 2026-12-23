import { describe, expect, it } from 'vitest'
import { calculateTax, isTaxCalculationError, type TaxAddress, type TaxRequest } from './calculator.js'
import { priceTaxedLines } from './line-pricing.js'
import { knownRates, ownRates, type OwnRate } from './own-rates.js'
import { fromBasisPoints, normalizeToBasisPoints, IL_VAT_SCHEDULE, resolveVatRate } from './rates-table/index.js'

const rates: OwnRate[] = [
  ...knownRates.DE,
  { country: 'NL', percent: 21, from: '2012-10-01', ref: 'Belastingdienst' },
  { country: 'NL', percent: 9, category: 'food', from: '2019-01-01' },
  { country: 'US', state: 'NY', percent: '8.875' },
  { country: 'US', state: 'NY', category: 'clothing', collect: false, reason: 'clothing under 110 dollars' },
  { country: 'US', state: 'OR', collect: false, reason: 'no sales tax' },
  { country: 'CA', percent: 5, name: 'GST' },
  { country: 'CA', state: 'QC', percent: 5, name: 'GST' },
  { country: 'CA', state: 'QC', percent: '9.975', name: 'QST' },
  { country: 'CA', state: 'QC', name: 'QST', category: 'books', collect: false, reason: 'books are exempt' },
]
const ask = (shipTo: TaxAddress, items: [bigint, string?][], more: Partial<TaxRequest> = {}, list = rates) => calculateTax(ownRates(list), {
  currency: 'EUR', priceMode: 'exclusive', date: '2026-12-23', shipTo, shipping: null,
  lines: items.map(([amountMinor, taxCategory], index) => ({ id: String(index), amountMinor, quantity: 1, taxCategory })), ...more,
})
const taxes = async (...input: Parameters<typeof ask>) => (await ask(...input)).lines.map((line) => line.taxMinor)
const codeOf = (work: Promise<unknown>) => work.then(() => 'fine', (error: unknown) => (isTaxCalculationError(error) ? error.code : error))

describe('ownRates', () => {
  it('takes the rate of the country, and the reduced one for a category', async () => {
    expect(await taxes({ country: 'NL' }, [[10000n], [10000n, 'food']])).toEqual([2100n, 900n])
    expect(await taxes({ country: 'DE' }, [[10000n], [10000n, 'food']])).toEqual([1900n, 700n])
  })

  it('takes the usual rate for a category that has no rate in this country', async () => {
    expect(await taxes({ country: 'NL' }, [[10000n, 'clothing']])).toEqual([2100n])
  })

  it('takes the rate of the state, with three decimals', async () => {
    expect(await taxes({ country: 'US', state: 'NY' }, [[10000n], [99n]])).toEqual([888n, 9n])
    expect(await taxes({ country: 'US', state: 'us-ny' }, [[10000n]])).toEqual([888n])
  })

  it('adds up two taxes, and keeps each with the order', async () => {
    const { lines } = await ask({ country: 'CA', state: 'QC' }, [[10000n], [10000n, 'books']])
    expect(lines[0]).toEqual({ id: '0', netMinor: 10000n, taxMinor: 1498n, evidence: [
      { jurisdiction: 'CA-QC', ruleRef: 'CA-QC GST', name: 'GST', percent: '5', taxMinor: '500', reason: null },
      { jurisdiction: 'CA-QC', ruleRef: 'CA-QC QST', name: 'QST', percent: '9.975', taxMinor: '998', reason: null },
    ] })
    expect(lines[1]).toMatchObject({ taxMinor: 500n, evidence: [{ name: 'GST', taxMinor: '500' }, { name: 'QST', taxMinor: '0', reason: 'books are exempt' }] })
    // Every other province has the rule of the country.
    expect(await taxes({ country: 'CA', state: 'AB' }, [[10000n]])).toEqual([500n])
  })

  it('shares the tax inside a price between two taxes', async () => {
    const { lines } = await ask({ country: 'CA', state: 'QC' }, [[11498n]], { priceMode: 'inclusive' })
    expect(lines[0]).toMatchObject({ netMinor: 10000n, taxMinor: 1498n, evidence: [{ taxMinor: '500' }, { taxMinor: '998' }] })
  })

  it('collects nothing only where the shop said so', async () => {
    const { lines } = await ask({ country: 'US', state: 'OR' }, [[10000n]])
    expect(lines[0]).toMatchObject({ taxMinor: 0n, evidence: [{ jurisdiction: 'US-OR', percent: '0', reason: 'no sales tax' }] })
    expect((await ask({ country: 'US', state: 'NY' }, [[5000n, 'clothing']])).lines[0]!.evidence).toMatchObject([{ reason: 'clothing under 110 dollars' }])
    await expect(ask({ country: 'US', state: 'CA' }, [[10000n]])).rejects.toMatchObject({
      code: 'TAX_NOT_CONFIGURED', retryable: false, message: 'no tax rate for US-CA', context: { country: 'US', state: 'CA' } })
    expect(await codeOf(ask({ country: 'GB' }, [[10000n]]))).toBe('TAX_NOT_CONFIGURED')
  })

  it('needs the state where the tax depends on it, also when the country has a rule', async () => {
    await expect(ask({ country: 'US' }, [[1n]])).rejects.toMatchObject({ code: 'TAX_ADDRESS_INVALID', context: { field: 'state' } })
    expect(await codeOf(ask({ country: 'CA', state: ' ' }, [[1n]]))).toBe('TAX_ADDRESS_INVALID')
  })

  it('has one rule for the rest of the world, if you write it', async () => {
    const list: OwnRate[] = [...rates, { country: '*', collect: false, reason: 'export' }]
    expect((await ask({ country: 'JP', state: '13' }, [[100n]], {}, list)).lines[0]!.evidence).toMatchObject([{ jurisdiction: 'JP', ruleRef: '*', reason: 'export' }])
    expect(await taxes({ country: 'NL' }, [[10000n]], {}, list)).toEqual([2100n])
    // It is for countries nobody thought of, not for a state that was forgotten.
    expect(await codeOf(ask({ country: 'US', state: 'CA' }, [[100n]], {}, list))).toBe('TAX_NOT_CONFIGURED')
  })

  it('knows a category that nobody named is a typing mistake', async () => {
    expect(await codeOf(ask({ country: 'NL' }, [[100n, 'foood']]))).toBe('TAX_CATEGORY_UNKNOWN')
  })

  it('takes the rate of the day of the sale', async () => {
    const list: OwnRate[] = [{ country: 'EE', percent: 22, from: '2024-01-01' }, { country: 'EE', percent: 24, from: '2025-07-01' }]
    const on = (date: string) => taxes({ country: 'EE' }, [[10000n]], { date }, list)
    expect([await on('2025-06-30'), await on('2025-07-01')]).toEqual([[2200n], [2400n]])
    await expect(on('2023-12-31')).rejects.toMatchObject({ code: 'TAX_NOT_CONFIGURED', context: { date: '2023-12-31' } })
    // Dutch food was taxed at the usual rate as long as no other rule had begun.
    expect(await taxes({ country: 'NL' }, [[10000n, 'food']], { date: '2018-12-31' })).toEqual([2100n])
  })

  it('stops collecting from a date on', async () => {
    const list: OwnRate[] = [{ country: 'CH', percent: '8.1', name: 'VAT' }, { country: 'CH', from: '2027-01-01', collect: false, reason: 'below the limit' }]
    expect(await taxes({ country: 'CH' }, [[10000n]], {}, list)).toEqual([810n])
    expect((await ask({ country: 'CH' }, [[10000n]], { date: '2027-01-01' }, list)).lines[0]!.evidence).toMatchObject([{ taxMinor: '0', reason: 'below the limit' }])
    // And it starts again.
    const again = [...list, { country: 'CH', percent: '8.5', name: 'VAT', from: '2028-01-01' }]
    expect((await ask({ country: 'CH' }, [[10000n]], { date: '2028-01-01' }, again)).lines[0]!.evidence).toMatchObject([{ percent: '8.5', taxMinor: '850' }])
  })

  describe('delivery', () => {
    it('has the rates of the goods, by their value', async () => {
      const result = await ask({ country: 'DE' }, [[3000n], [1000n, 'food']], { shipping: { amountMinor: 401n }, priceMode: 'inclusive' })
      // 3.01 of it with 19% and 1.00 with 7%.
      expect(result.shipping).toMatchObject({ netMinor: 346n, taxMinor: 55n, evidence: [{ percent: '19', taxMinor: '48' }, { percent: '7', taxMinor: '7' }] })
      expect((await ask({ country: 'DE' }, [[1000n, 'food']], { shipping: { amountMinor: 400n } })).shipping).toMatchObject({ taxMinor: 28n })
    })

    it('has a rule of its own if the place has one', async () => {
      const list: OwnRate[] = [{ country: 'US', state: 'CA', percent: '7.25' }, { country: 'US', state: 'CA', category: 'shipping', collect: false, reason: 'delivery on its own line' }]
      expect((await ask({ country: 'US', state: 'CA' }, [[1000n]], { shipping: { amountMinor: 500n } }, list)).shipping).toMatchObject({ taxMinor: 0n, evidence: [{ reason: 'delivery on its own line' }] })
    })

    it('has the usual rate when the goods are free', async () => {
      expect((await ask({ country: 'NL' }, [[0n, 'food']], { shipping: { amountMinor: 1000n } })).shipping).toMatchObject({ taxMinor: 210n })
    })
  })

  it('counts like priceTaxedLines for one tax with whole basis points', async () => {
    for (const priceMode of ['inclusive', 'exclusive'] as const) for (const basisPoints of [1, 550, 700, 1800, 1900, 2000, 10000]) for (const amountMinor of [0n, 1n, 2n, 99n, 1500n, 123456789n]) {
      const [line] = (await ask({ country: 'XX' }, [[amountMinor]], { priceMode }, [{ country: 'XX', percent: (basisPoints / 100).toFixed(2) }])).lines
      const expected = priceTaxedLines({ currency: 'EUR', lines: [{ id: 'a', currency: 'EUR', unitAmountMinor: amountMinor, quantity: 1, priceMode, discountMinor: 0n,
        rate: { basisPoints, jurisdiction: 'XX', ruleRef: 'a' } }] })
      expect([line!.netMinor, line!.taxMinor]).toEqual([expected.netMinor, expected.taxMinor])
    }
  })

  it('has the rates of the tables, for every date', async () => {
    for (const { effectiveFrom, value, unit } of IL_VAT_SCHEDULE) {
      expect(await taxes({ country: 'IL' }, [[10000n]], { date: effectiveFrom }, [...knownRates.IL])).toEqual([normalizeToBasisPoints(value, unit)])
      expect(resolveVatRate(IL_VAT_SCHEDULE, effectiveFrom)).toBe(fromBasisPoints(normalizeToBasisPoints(value, unit)))
    }
    expect(await taxes({ country: 'FR' }, [[10000n], [10000n, 'books']], {}, [...knownRates.FR])).toEqual([2000n, 550n])
  })

  it.each<[string, unknown]>([
    ['country', { country: 'Germany', percent: 19 }],
    ['state', { country: 'US', state: 'New York', percent: 8 }],
    ['from', { country: 'DE', percent: 19, from: '1.1.2007' }],
    ['percent', { country: 'DE', percent: '19%' }],
    ['percent', { country: 'DE', percent: 0 }],
    ['percent', { country: 'DE' }],
    ['reason', { country: 'DE', collect: false }],
    ['category', { country: 'DE', percent: 19, category: ' ' }],
  ])('refuses a list with a wrong %s', (field, rate) => {
    expect(() => ownRates([rate as OwnRate])).toThrow(`rate 1 has a wrong ${field}`)
  })

  it('refuses two rates for the same thing', () => {
    expect(() => ownRates([{ country: 'DE', percent: 19 }, { country: 'DE', percent: 16 }])).toThrow('two rates for the same thing: DE')
  })
})
