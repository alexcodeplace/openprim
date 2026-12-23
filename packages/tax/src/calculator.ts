import type { TaxRateEvidence } from './line-pricing.js'

/** What a visitor may know. The other codes stay inside. */
const PUBLIC_TAX_CALCULATION: Partial<Record<string, number>> = {
  TAX_ADDRESS_INVALID: 422,
  TAX_UNAVAILABLE: 503,
}

/** Where the goods go. `state` is the code of the state or province, such as NY or QC. */
export interface TaxAddress {
  country: string
  state?: string | null | undefined
  postalCode?: string | null | undefined
  city?: string | null | undefined
  line1?: string | null | undefined
}
export interface TaxRequestLine {
  id: string
  /** What the whole line costs, after its discount. Whether tax is in it is the `priceMode` of the request. */
  amountMinor: bigint
  quantity: number
  /** What kind of product it is, for places that tax food or books differently. A name of your choice. */
  taxCategory?: string | null | undefined
}
export interface TaxRequest {
  currency: string
  priceMode: 'inclusive' | 'exclusive'
  /** The legal date of the sale, YYYY-MM-DD. Your own rates use it. Stripe Tax does not: it takes the moment of the calculation. */
  date: string
  shipTo: TaxAddress
  lines: readonly TaxRequestLine[]
  shipping: { amountMinor: bigint; taxCategory?: string | null | undefined } | null
}
/** One tax on one line. Save it with the order, so that a refund uses the same numbers. */
export interface TaxEvidence extends Pick<TaxRateEvidence, 'jurisdiction' | 'ruleRef'> {
  /** Such as VAT, GST or QST. */
  name: string | null
  /** The rate as a decimal, such as "19" or "9.975". Basis points cannot hold the second one. */
  percent: string
  /** What this tax came to in minor units, as text: `JSON.stringify` refuses a bigint, and this is made to be saved. */
  taxMinor: string
  /** Why nothing was collected, or less than usual. Null for an ordinary rate. */
  reason: string | null
}
export interface TaxedAmount {
  netMinor: bigint
  taxMinor: bigint
  evidence: readonly TaxEvidence[]
}
export interface TaxResult {
  /** One for each line of the request. */
  lines: readonly (TaxedAmount & { id: string })[]
  shipping: TaxedAmount | null
  /** What the provider calls this calculation. It is needed to record the sale after the payment. */
  calculationRef: string | null
}
/** The one function a checkout asks for tax. `ownRates()` and `stripeTax().calculate` are two of them, yours can be a third. */
export type TaxCalculator = (request: TaxRequest) => TaxResult | Promise<TaxResult>

export type TaxCalculationErrorCode =
  | 'TAX_NOT_CONFIGURED'
  | 'TAX_ADDRESS_INVALID'
  | 'TAX_CATEGORY_UNKNOWN'
  | 'TAX_INVALID_INPUT'
  | 'TAX_INVALID_RESULT'
  | 'TAX_PROVIDER_REJECTED'
  | 'TAX_UNAVAILABLE'

export class TaxCalculationError extends Error {
  get publicError() { return { code: this.code, status: PUBLIC_TAX_CALCULATION[this.code] } }
  override readonly name = 'TaxCalculationError'
  /** True when the same request can succeed later, because the provider did not answer. */
  readonly retryable: boolean

  constructor(
    readonly code: TaxCalculationErrorCode,
    message: string,
    readonly context: Readonly<Record<string, string | null>> = {},
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.retryable = code === 'TAX_UNAVAILABLE'
  }
}
export function isTaxCalculationError(error: unknown): error is TaxCalculationError {
  return typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'TaxCalculationError'
    && typeof (error as { code?: unknown }).code === 'string' && typeof (error as { retryable?: unknown }).retryable === 'boolean'
}

const inputError = (field: string) => new TaxCalculationError('TAX_INVALID_INPUT', `invalid tax request: ${field}`, { field })
const resultError = (detail: string) => new TaxCalculationError('TAX_INVALID_RESULT', `the tax calculator gave a wrong answer: ${detail}`)
const isAmount = (value: unknown): value is bigint => typeof value === 'bigint' && value >= 0n

function assertRequest(request: TaxRequest): void {
  if (!/^[A-Z]{3}$/.test(request.currency)) throw inputError('currency')
  if (request.priceMode !== 'inclusive' && request.priceMode !== 'exclusive') throw inputError('priceMode')
  if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(request.date)) throw inputError('date')
  if (!/^[A-Z]{2}$/.test(request.shipTo?.country)) throw new TaxCalculationError('TAX_ADDRESS_INVALID', 'the address has no country code', { field: 'country' })
  if (!Array.isArray(request.lines) || request.lines.length === 0) throw inputError('lines')
  for (const line of request.lines as readonly TaxRequestLine[]) {
    if (typeof line.id !== 'string' || line.id === '') throw inputError('id')
    if (!isAmount(line.amountMinor)) throw inputError('amountMinor')
    if (!Number.isSafeInteger(line.quantity) || line.quantity < 1) throw inputError('quantity')
  }
  if (new Set(request.lines.map((line) => line.id)).size !== request.lines.length) throw inputError('id')
  if (request.shipping !== null && !isAmount(request.shipping?.amountMinor)) throw inputError('shipping')
}

function assertTaxed(taxed: TaxedAmount, amount: bigint, mode: TaxRequest['priceMode'], what: string): void {
  if (!isAmount(taxed.netMinor) || !isAmount(taxed.taxMinor)) throw resultError(`${what} has no amounts`)
  if ((mode === 'inclusive' ? taxed.netMinor + taxed.taxMinor : taxed.netMinor) !== amount) throw resultError(`${what} does not add up`)
  if (!Array.isArray(taxed.evidence) || taxed.evidence.length === 0) throw resultError(`${what} has no evidence`)
  // A rate can round to nothing on a small amount. Nothing without a rate and without a reason is a mistake.
  const explained = (taxed.evidence as readonly TaxEvidence[]).some((each) => each.reason !== null || Number(each.percent) > 0)
  if (taxed.taxMinor === 0n && amount > 0n && !explained) throw resultError(`${what} has no tax and no reason`)
}

/**
 * Asks a calculator, and checks the question and the answer. A checkout calls this, not the function itself: a missing line, an
 * amount that does not add up or a zero without a reason stops here. An error that is not ours counts as "not available".
 */
export async function calculateTax(calculator: TaxCalculator, request: TaxRequest): Promise<TaxResult> {
  assertRequest(request)
  let result: TaxResult
  try {
    result = await calculator(request)
  } catch (error) {
    if (isTaxCalculationError(error)) throw error
    throw new TaxCalculationError('TAX_UNAVAILABLE', 'the tax calculator failed', {}, { cause: error })
  }
  if (!Array.isArray(result?.lines) || result.lines.length !== request.lines.length) throw resultError('lines are missing')
  for (const line of request.lines) {
    const taxed = (result.lines as TaxResult['lines']).find((each) => each.id === line.id)
    if (!taxed) throw resultError(`line ${line.id} is missing`)
    assertTaxed(taxed, line.amountMinor, request.priceMode, `line ${line.id}`)
  }
  if (request.shipping !== null && !result.shipping) throw resultError('shipping is missing')
  // Some states add a fee to a delivery that is free, so there can be shipping in the answer and none in the question.
  if (result.shipping) assertTaxed(result.shipping, request.shipping?.amountMinor ?? 0n, request.priceMode, 'shipping')
  return result
}

/**
 * Splits a refund of a line, or of shipping, into price and tax, with the numbers of the sale. `refundedMinor` is what went back
 * before, tax included. Refunds in parts add up to exactly the tax of the sale.
 */
export function splitRefund(sold: Pick<TaxedAmount, 'netMinor' | 'taxMinor'>, refundedMinor: bigint, amountMinor: bigint): { netMinor: bigint; taxMinor: bigint } {
  const total = sold.netMinor + sold.taxMinor
  if (!isAmount(refundedMinor) || !isAmount(amountMinor) || refundedMinor + amountMinor > total) throw inputError('amountMinor')
  if (total === 0n) return { netMinor: 0n, taxMinor: 0n }
  const taxOf = (amount: bigint) => (2n * amount * sold.taxMinor + total) / (2n * total)
  const taxMinor = taxOf(refundedMinor + amountMinor) - taxOf(refundedMinor)
  return { netMinor: amountMinor - taxMinor, taxMinor }
}
