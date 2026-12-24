import { applyVat, extractVat } from './rates-table/vat-math.js'
import { fromBasisPoints, type VatRate } from './rates-table/resolve.js'

export interface TaxRateEvidence { basisPoints: number; jurisdiction: string; ruleRef: string }
export interface TaxPriceLine {
  id: string
  currency: string
  unitAmountMinor: bigint
  qty: number
  priceMode: 'inclusive' | 'exclusive'
  discountMinor: bigint
  rate: TaxRateEvidence
}
export interface TaxPricedLine extends TaxPriceLine {
  unitNetMinor: bigint
  originalNetMinor: bigint
  discountNetMinor: bigint
  netMinor: bigint
  taxMinor: bigint
  totalMinor: bigint
  savingsMinor: bigint
}
export interface TaxPricingResult {
  currency: string
  lines: TaxPricedLine[]
  originalNetMinor: bigint
  discountNetMinor: bigint
  netMinor: bigint
  taxMinor: bigint
  totalMinor: bigint
  savingsMinor: bigint
}
export interface TaxPricingInput { currency: string; lines: readonly TaxPriceLine[] }
export type TaxPricingErrorCode = 'TAX_PRICING_INVALID_INPUT' | 'TAX_PRICING_OVERFLOW'
export class TaxPricingError extends Error {
  override readonly name = 'TaxPricingError'
  constructor(readonly code: TaxPricingErrorCode, readonly field: string) { super(code) }
}
export function isTaxPricingError(error: unknown): error is TaxPricingError {
  if (!error || typeof error !== 'object') return false
  const value = error as Record<string, unknown>
  return value.name === 'TaxPricingError' && (value.code === 'TAX_PRICING_INVALID_INPUT' || value.code === 'TAX_PRICING_OVERFLOW')
    && typeof value.message === 'string' && typeof value.field === 'string'
}
const MAX_MINOR = 9_223_372_036_854_775_807n
function invalid(field: string): never { throw new TaxPricingError('TAX_PRICING_INVALID_INPUT', field) }
function object(value: unknown, field: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(field)
}
function text(value: unknown, field: string, max = 200): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > max || value.trim() !== value
    || /[\x00-\x1f\x7f\ud800-\udfff]/u.test(value)) invalid(field)
  return value
}
function currency(value: unknown): string {
  const result = text(value, 'currency', 3)
  if (!/^[A-Z]{3}$/.test(result)) invalid('currency')
  return result
}
function inputAmount(value: unknown, field: string): bigint {
  if (typeof value !== 'bigint' || value < 0n || value > MAX_MINOR) invalid(field)
  return value
}
function bounded(value: bigint, field: string): bigint {
  if (value < 0n || value > MAX_MINOR) throw new TaxPricingError('TAX_PRICING_OVERFLOW', field)
  return value
}
function copyLine(input: TaxPriceLine, expectedCurrency: string): TaxPriceLine {
  object(input, 'line'); object(input.rate, 'rate')
  const id = text(input.id, 'id', 128), lineCurrency = currency(input.currency)
  if (lineCurrency !== expectedCurrency) invalid('currency')
  const unitAmountMinor = inputAmount(input.unitAmountMinor, 'unitAmountMinor')
  const discountMinor = inputAmount(input.discountMinor, 'discountMinor')
  const qty = input.qty, priceMode = input.priceMode, basisPoints = input.rate.basisPoints
  if (!Number.isSafeInteger(qty) || qty < 1 || qty > 2_147_483_647) invalid('qty')
  if (priceMode !== 'inclusive' && priceMode !== 'exclusive') invalid('priceMode')
  if (!Number.isSafeInteger(basisPoints) || basisPoints < 0 || basisPoints > 1_000_000) invalid('basisPoints')
  if (discountMinor > bounded(unitAmountMinor * BigInt(qty), 'enteredLineTotal')) invalid('discountMinor')
  return { id, currency: lineCurrency, unitAmountMinor, qty, priceMode, discountMinor,
    rate: { basisPoints, jurisdiction: text(input.rate.jurisdiction, 'jurisdiction'), ruleRef: text(input.rate.ruleRef, 'ruleRef') } }
}
function split(amount: bigint, mode: TaxPriceLine['priceMode'], rate: VatRate): { net: bigint; tax: bigint; gross: bigint } {
  if (mode === 'inclusive') {
    const result = extractVat(amount, rate)
    return { net: result.net, tax: result.vat, gross: amount }
  }
  const result = applyVat(amount, rate)
  return { net: amount, tax: result.vat, gross: result.gross }
}
function priceLine(input: TaxPriceLine): TaxPricedLine {
  const rate = fromBasisPoints(input.rate.basisPoints), quantity = BigInt(input.qty)
  const original = split(input.unitAmountMinor, input.priceMode, rate)
  const originalNetMinor = bounded(original.net * quantity, 'originalNetMinor')
  const originalGross = bounded(original.gross * quantity, 'originalGrossMinor')
  const perUnitDiscount = input.discountMinor / quantity, remainder = input.discountMinor % quantity
  const regular = split(input.unitAmountMinor - perUnitDiscount, input.priceMode, rate)
  const regularCount = quantity - remainder
  let netMinor = regular.net * regularCount, taxMinor = regular.tax * regularCount
  if (remainder > 0n) {
    const extraDiscount = split(input.unitAmountMinor - perUnitDiscount - 1n, input.priceMode, rate)
    netMinor += extraDiscount.net * remainder
    taxMinor += extraDiscount.tax * remainder
  }
  netMinor = bounded(netMinor, 'netMinor'); taxMinor = bounded(taxMinor, 'taxMinor')
  const totalMinor = bounded(netMinor + taxMinor, 'totalMinor')
  return { ...input, unitNetMinor: original.net, originalNetMinor,
    discountNetMinor: bounded(originalNetMinor - netMinor, 'discountNetMinor'), netMinor, taxMinor, totalMinor,
    savingsMinor: bounded(originalGross - totalMinor, 'savingsMinor') }
}
/** Pure configured pricing. Rate selection, legal applicability and tender funding belong to their explicit owners. */
export function priceTaxedLines(input: TaxPricingInput): TaxPricingResult {
  object(input, 'input')
  const currencyCode = currency(input.currency)
  if (!Array.isArray(input.lines) || input.lines.length < 1 || input.lines.length > 512) invalid('lines')
  const lines = Array.from(input.lines, line => copyLine(line, currencyCode))
  if (new Set(lines.map(line => line.id)).size !== lines.length) invalid('id')
  const result: TaxPricingResult = { currency: currencyCode, lines: [], originalNetMinor: 0n,
    discountNetMinor: 0n, netMinor: 0n, taxMinor: 0n, totalMinor: 0n, savingsMinor: 0n }
  for (const line of lines) {
    const priced = priceLine(line)
    result.lines.push(priced)
    for (const field of ['originalNetMinor', 'discountNetMinor', 'netMinor', 'taxMinor', 'totalMinor', 'savingsMinor'] as const) {
      result[field] = bounded(result[field] + priced[field], field)
    }
  }
  bounded(result.totalMinor + result.savingsMinor, 'originalGrossMinor')
  return result
}
