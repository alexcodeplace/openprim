import { describe, expect, it } from 'vitest'
import { applyVat, extractVat, fromBasisPoints } from './rates-table/index.js'
import { priceTaxedLines, TaxPricingError, isTaxPricingError, type TaxPriceLine } from './line-pricing.js'

function line(patch: Partial<TaxPriceLine> = {}): TaxPriceLine {
  return { id: 'product-one', currency: 'USD', unitAmountMinor: 119n, qty: 3, priceMode: 'inclusive',
    discountMinor: 0n, rate: { basisPoints: 1900, jurisdiction: 'configured-region', ruleRef: 'fixture-rate-v1' }, ...patch }
}
function oracle(input: TaxPriceLine) {
  const quantity = BigInt(input.qty), rate = fromBasisPoints(input.rate.basisPoints)
  const original = input.priceMode === 'inclusive' ? extractVat(input.unitAmountMinor, rate) : { net: input.unitAmountMinor, vat: applyVat(input.unitAmountMinor, rate).vat }
  let net = 0n, tax = 0n
  for (let index = 0n; index < quantity; index++) {
    const paid = input.unitAmountMinor - input.discountMinor / quantity - (index < input.discountMinor % quantity ? 1n : 0n)
    const value = input.priceMode === 'inclusive' ? extractVat(paid, rate) : { net: paid, vat: applyVat(paid, rate).vat }
    net += value.net; tax += value.vat
  }
  const originalNet = original.net * quantity
  return { unitNetMinor: original.net, originalNetMinor: originalNet, discountNetMinor: originalNet - net,
    netMinor: net, taxMinor: tax, totalMinor: net + tax, savingsMinor: (original.net + original.vat) * quantity - net - tax }
}

describe('tax configured line pricing', () => {
  it('preserves original per-unit tax and computes uneven inclusive discounts exactly', () => {
    const original = line()
    const result = priceTaxedLines({ currency: 'USD', lines: [original] })
    expect(result.lines[0]).toMatchObject({ unitNetMinor: 100n, originalNetMinor: 300n, discountNetMinor: 0n, taxMinor: 57n, totalMinor: 357n })
    const discounted = priceTaxedLines({ currency: 'USD', lines: [line({ discountMinor: 1n })] })
    expect(discounted.lines[0]).toMatchObject(oracle(line({ discountMinor: 1n })))
    expect(discounted.totalMinor).toBe(356n)
  })

  it('adds exclusive VAT after allocating the actual entered-net discount', () => {
    const input = line({ unitAmountMinor: 100n, priceMode: 'exclusive', discountMinor: 1n })
    const result = priceTaxedLines({ currency: 'USD', lines: [input] })
    expect(result.lines[0]).toMatchObject(oracle(input))
    expect(result.originalNetMinor).toBe(300n)
    expect(result.discountNetMinor).toBe(1n)
    expect(result.netMinor + result.taxMinor).toBe(result.totalMinor)
  })

  it('matches explicit existing VAT primitives over deterministic quantity, rate and partial-cent cases', () => {
    for (const mode of ['inclusive', 'exclusive'] as const) {
      for (const qty of [1, 2, 3, 7, 31]) {
        for (const unit of [0n, 1n, 2n, 19n, 99n, 119n, 1001n]) {
          for (const basisPoints of [0, 500, 1700, 1900, 10000]) {
            const gross = unit * BigInt(qty)
            for (const discountMinor of new Set([0n, gross, gross / 2n, gross > 0n ? 1n : 0n])) {
              const input = line({ qty, unitAmountMinor: unit, priceMode: mode, discountMinor,
                rate: { basisPoints, jurisdiction: 'fixture', ruleRef: 'matrix' } })
              const result = priceTaxedLines({ currency: 'USD', lines: [input] })
              expect(result.lines[0]).toMatchObject(oracle(input))
              expect(result.originalNetMinor - result.discountNetMinor).toBe(result.netMinor)
              expect(result.netMinor + result.taxMinor).toBe(result.totalMinor)
            }
          }
        }
      }
    }
  })

  it('returns a full discount as zero paid tax/net without leaving rounding residue', () => {
    for (const priceMode of ['inclusive','exclusive'] as const) {
      const result = priceTaxedLines({ currency: 'USD', lines: [line({ priceMode, discountMinor: 357n })] })
      expect(result.netMinor).toBe(0n); expect(result.taxMinor).toBe(0n); expect(result.totalMinor).toBe(0n)
      expect(result.discountNetMinor).toBe(result.originalNetMinor)
    }
  })

  it('handles very large quantities without expanding per-unit storage or losing bigint precision', () => {
    const result = priceTaxedLines({ currency: 'JPY', lines: [line({ currency: 'JPY', qty: 2147483647,
      unitAmountMinor: 4000000n, discountMinor: 123456789n, rate: { basisPoints: 0, jurisdiction: 'fixture', ruleRef: 'zero' } })] })
    expect(result.lines).toHaveLength(1)
    expect(result.totalMinor).toBe(4000000n * 2147483647n - 123456789n)
  })

  it('retains exact amounts above JavaScript integer precision', () => {
    const huge = 9007199254740993n
    const result = priceTaxedLines({ currency: 'USD', lines: [line({ unitAmountMinor: huge, qty: 1,
      rate: { basisPoints: 0, jurisdiction: 'fixture', ruleRef: 'zero' } })] })
    expect(result.totalMinor).toBe(huge)
    expect(result.totalMinor).not.toBe(BigInt(Number(huge)))
  })

  it('combines different explicit service/product rates while retaining every source rule', () => {
    const product = line({ id: 'sku', qty: 2 })
    const shipping = line({ id: 'shipping-seller', qty: 1, unitAmountMinor: 20n, priceMode: 'exclusive',
      rate: { basisPoints: 500, jurisdiction: 'shipping-region', ruleRef: 'shipping-rule' } })
    const result = priceTaxedLines({ currency: 'USD', lines: [product, shipping] })
    expect(result.lines[1]?.rate).toEqual(shipping.rate)
    expect(result.lines[1]?.totalMinor).toBe(21n)
    expect(result.totalMinor).toBe(259n)
    expect(result.totalMinor).toBe(result.lines.reduce((sum, item) => sum + item.totalMinor, 0n))
  })

  it('copies rate and result fields instead of mutating or retaining caller-owned evidence', () => {
    const input = line()
    const before = structuredClone(input)
    const result = priceTaxedLines({ currency: 'USD', lines: [input] })
    expect(input).toEqual(before)
    input.rate.ruleRef = 'changed'
    input.unitAmountMinor = 999n
    expect(result.lines[0]?.rate.ruleRef).toBe('fixture-rate-v1')
    expect(result.lines[0]?.unitAmountMinor).toBe(119n)
    result.lines[0]!.rate.jurisdiction = 'changed-output'
    expect(input.rate.jurisdiction).toBe('configured-region')
  })

  it.each([
    { unitAmountMinor: -1n }, { unitAmountMinor: 100 as unknown as bigint }, { quantity: 0 }, { quantity: 1.5 },
    { quantity: 2147483648 }, { discountMinor: -1n }, { discountMinor: 358n },
    { priceMode: 'guessed' as TaxPriceLine['priceMode'] }, { currency: 'EUR' }, { id: '' },
    { rate: { basisPoints: 0.1, jurisdiction: 'x', ruleRef: 'y' } },
    { rate: { basisPoints: -1, jurisdiction: 'x', ruleRef: 'y' } },
    { rate: { basisPoints: 1000001, jurisdiction: 'x', ruleRef: 'y' } },
    { rate: { basisPoints: 1900, jurisdiction: '', ruleRef: 'y' } },
    { rate: { basisPoints: 1900, jurisdiction: 'x', ruleRef: 'secret\nvalue' } },
  ])('rejects malformed input with safe structural errors: %o', patch => {
    expect(() => priceTaxedLines({ currency: 'USD', lines: [line(patch)] })).toThrow(TaxPricingError)
    try { priceTaxedLines({ currency: 'USD', lines: [line(patch)] }) }
    catch (error) {
      expect(isTaxPricingError(error)).toBe(true)
      expect((error as Error).message).not.toContain('secret')
    }
  })

  it('rejects unknown list structure, sparse arrays, duplicate IDs and invalid root currency', () => {
    for (const lines of [[], new Array<TaxPriceLine>(1), [line(), line()], Array.from({ length: 513 }, (_, id) => line({ id: String(id) }))]) {
      expect(() => priceTaxedLines({ currency: 'USD', lines })).toThrow(TaxPricingError)
    }
    expect(() => priceTaxedLines({ currency: 'usd', lines: [line()] })).toThrow(TaxPricingError)
  })

  it('bounds original aggregate gross even if discounts make the final total fit', () => {
    const item = line({ qty: 1, priceMode: 'exclusive', unitAmountMinor: 4000000000000000000n,
      discountMinor: 400000000000000000n, rate: { basisPoints: 2500, jurisdiction: 'x', ruleRef: 'y' } })
    expect(() => priceTaxedLines({ currency: 'USD', lines: [item, { ...item, id: 'second' }] })).toThrow(TaxPricingError)
  })

  it('recognizes cross-realm structural error identities without trusting arbitrary names', () => {
    const error = new TaxPricingError('TAX_PRICING_INVALID_INPUT', 'rate')
    expect(isTaxPricingError(error)).toBe(true)
    expect(isTaxPricingError({ name: error.name, code: error.code, field: error.field, message: error.message })).toBe(true)
    expect(isTaxPricingError({ name: error.name, code: 'OTHER', field: 'rate', message: '' })).toBe(false)
    expect(isTaxPricingError(null)).toBe(false)
  })

  it('rejects original and aggregate signed64 overflow rather than clamping values', () => {
    const max = 9223372036854775807n
    const rate = { basisPoints: 0, jurisdiction: 'x', ruleRef: 'y' }
    expect(() => priceTaxedLines({ currency: 'USD', lines: [line({ unitAmountMinor: max, qty: 2, rate })] })).toThrow(TaxPricingError)
    expect(() => priceTaxedLines({ currency: 'USD', lines: [line({ unitAmountMinor: max, qty: 1, priceMode: 'exclusive' })] })).toThrow(TaxPricingError)
    expect(() => priceTaxedLines({ currency: 'USD', lines: [line({ unitAmountMinor: max, qty: 1, rate }), line({ id: 'extra', unitAmountMinor: 1n, qty: 1, rate })] })).toThrow(TaxPricingError)
  })
})
