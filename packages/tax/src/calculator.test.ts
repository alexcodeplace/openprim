import { describe, expect, it } from 'vitest'
import { calculateTax, isTaxCalculationError, splitRefund, TaxCalculationError, type TaxCalculator, type TaxedAmount, type TaxRequest, type TaxResult } from './calculator.js'

const request: TaxRequest = {
  currency: 'EUR', priceMode: 'inclusive', date: '2026-12-23', shipTo: { country: 'NL' },
  lines: [{ id: 'mug', amountMinor: 2420n, quantity: 2 }, { id: 'free', amountMinor: 0n, quantity: 1 }], shipping: { amountMinor: 605n },
}
const taxed = (netMinor: bigint, taxMinor: bigint, percent = '21', reason: string | null = null): TaxedAmount =>
  ({ netMinor, taxMinor, evidence: [{ jurisdiction: 'NL', ruleRef: 'mine', name: null, percent, taxMinor: String(taxMinor), reason }] })
const answer: TaxResult = { lines: [{ id: 'mug', ...taxed(2000n, 420n) }, { id: 'free', ...taxed(0n, 0n) }], shipping: taxed(500n, 105n), calculationRef: null }
const codeOf = (work: Promise<unknown>) => work.then(() => 'fine', (error: unknown) => (isTaxCalculationError(error) ? error.code : error))

describe('calculateTax', () => {
  it('passes the question on and the answer back, for a plain function too', async () => {
    let asked: TaxRequest | undefined
    expect(await calculateTax((question) => { asked = question; return answer }, request)).toBe(answer)
    expect(asked).toBe(request)
  })

  it.each<[string, Partial<TaxResult>]>([
    ['a line is missing', { lines: answer.lines.slice(0, 1) }],
    ['a line has another ID', { lines: [answer.lines[0]!, { ...answer.lines[1]!, id: 'other' }] }],
    ['a line does not add up to its price', { lines: [{ id: 'mug', ...taxed(2000n, 421n) }, answer.lines[1]!] }],
    ['shipping is missing', { shipping: null }],
    ['there is no evidence', { shipping: { ...taxed(500n, 105n), evidence: [] } }],
    ['there is no tax, and no reason', { shipping: taxed(605n, 0n, '0') }],
  ])('stops when %s', async (_, wrong) => {
    expect(await codeOf(calculateTax(() => ({ ...answer, ...wrong }), request))).toBe('TAX_INVALID_RESULT')
  })

  it('accepts no tax when somebody says why, and a rate that rounds to nothing', async () => {
    await calculateTax(() => ({ ...answer, shipping: taxed(605n, 0n, '0', 'not_collecting') }), request)
    await calculateTax(() => ({ lines: [{ id: 'a', ...taxed(1n, 0n) }], shipping: null, calculationRef: null }),
      { ...request, lines: [{ id: 'a', amountMinor: 1n, quantity: 1 }], shipping: null })
  })

  it.each<[string, unknown, string]>([
    ['currency', { currency: 'eur' }, 'TAX_INVALID_INPUT'],
    ['price mode', { priceMode: 'net' }, 'TAX_INVALID_INPUT'],
    ['date', { date: '23.12.2026' }, 'TAX_INVALID_INPUT'],
    ['country', { shipTo: { country: 'Netherlands' } }, 'TAX_ADDRESS_INVALID'],
    ['lines', { lines: [] }, 'TAX_INVALID_INPUT'],
    ['amount', { lines: [{ id: 'a', amountMinor: -1n, quantity: 1 }] }, 'TAX_INVALID_INPUT'],
    ['quantity', { lines: [{ id: 'a', amountMinor: 1n, quantity: 0 }] }, 'TAX_INVALID_INPUT'],
    ['the same ID twice', { lines: [request.lines[0], request.lines[0]] }, 'TAX_INVALID_INPUT'],
    ['shipping', { shipping: { amountMinor: 5 } }, 'TAX_INVALID_INPUT'],
  ])('does not ask with a wrong %s', async (_, wrong, code) => {
    let asked = false
    const calculator: TaxCalculator = () => { asked = true; return answer }
    expect(await codeOf(calculateTax(calculator, { ...request, ...(wrong as Partial<TaxRequest>) }))).toBe(code)
    expect(asked).toBe(false)
  })

  it('makes an error of your own function retryable, and leaves ours as they are', async () => {
    const cause = new Error('socket closed')
    await expect(calculateTax(() => Promise.reject(cause), request)).rejects.toMatchObject({ code: 'TAX_UNAVAILABLE', retryable: true, cause })
    const ours = new TaxCalculationError('TAX_NOT_CONFIGURED', 'no')
    await expect(calculateTax(() => { throw ours }, request)).rejects.toBe(ours)
    expect(ours.retryable).toBe(false)
  })
})

describe('splitRefund', () => {
  it('gives back the tax of the sale in parts, to the last cent', () => {
    // Three mugs for 44.97 with 19%: 7.18 of tax, which three does not divide.
    const sold = { netMinor: 3779n, taxMinor: 718n }
    const parts = [0n, 1499n, 2998n].map((before) => splitRefund(sold, before, 1499n))
    expect(parts.map((part) => part.taxMinor)).toEqual([239n, 240n, 239n])
    expect(parts.reduce((sum, part) => sum + part.netMinor, 0n)).toBe(3779n)
  })

  it('refuses more than was paid', () => {
    expect(() => splitRefund({ netMinor: 100n, taxMinor: 19n }, 100n, 20n)).toThrow(TaxCalculationError)
    expect(splitRefund({ netMinor: 0n, taxMinor: 0n }, 0n, 0n)).toEqual({ netMinor: 0n, taxMinor: 0n })
  })
})
