import { EU_REDUCED_RATE_MATRIX, EU_VAT_SCHEDULES, IL_VAT_SCHEDULE } from './rates-table/dataset.js'
import { normalizeToBasisPoints, type VatScheduleEntry } from './rates-table/resolve.js'
import { TaxCalculationError, type TaxCalculator, type TaxedAmount, type TaxEvidence, type TaxRequest } from './calculator.js'

interface Rule {
  /** Two letters, or `*` for every country that has no rule of its own. */
  country: string
  /** A state or province. Its rules replace the ones of the country. */
  state?: string | undefined
  /** Only for products with this `taxCategory`. `shipping` is for the delivery. */
  category?: string | undefined
  /** The first day it holds, YYYY-MM-DD. Without it, always. */
  from?: string | undefined
  /** Set it where two taxes apply together, such as GST and QST. */
  name?: string | undefined
  /** Where you have the rate from. It is saved with the order. */
  ref?: string | undefined
}
/** A rate, or a place where you collect nothing and say why. */
export type OwnRate = Rule & (
  | { percent: string | number; collect?: true | undefined }
  | { collect: false; reason: string; percent?: undefined }
)

/** One percent in the unit the rates are kept in. Six decimals are enough for every rate there is. */
const PERCENT = 1_000_000n
const WHOLE = 100n * PERCENT

type ParsedRule = Rule & { units: bigint; percent: string; reason: string | null; ref: string }

function parsePercent(value: unknown, fail: (field: string) => never): bigint {
  const [, whole, decimals = ''] = /^(\d{1,4})(?:\.(\d{1,6}))?$/.exec(String(value)) ?? fail('percent')
  return BigInt(whole!) * PERCENT + BigInt(decimals.padEnd(6, '0'))
}
const placeOf = (rule: Pick<Rule, 'country' | 'state'>) => (rule.state === undefined ? rule.country : `${rule.country}-${rule.state}`)

function parse(rule: OwnRate, index: number): ParsedRule {
  const fail = (field: string): never => {
    throw new TaxCalculationError('TAX_INVALID_INPUT', `rate ${index + 1} has a wrong ${field}`, { field })
  }
  if (rule.country !== '*' && !/^[A-Z]{2}$/.test(rule.country)) fail('country')
  if (rule.state !== undefined && (rule.country === '*' || !/^[A-Z0-9]{1,3}$/.test(rule.state))) fail('state')
  if (rule.from !== undefined && !/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(rule.from)) fail('from')
  for (const field of ['category', 'name', 'ref'] as const) if (rule[field] !== undefined && rule[field]!.trim() === '') fail(field)
  const ref = rule.ref ?? [placeOf(rule), rule.name, rule.category, rule.from && `from ${rule.from}`].filter(Boolean).join(' ')
  if (rule.collect === false) {
    if (typeof rule.reason !== 'string' || rule.reason.trim() === '') fail('reason')
    return { ...rule, units: 0n, percent: '0', ref }
  }
  const units = parsePercent(rule.percent, fail)
  // Nothing to collect has to be said with `collect: false` and a reason.
  if (units === 0n) fail('percent')
  return { ...rule, units, percent: String(rule.percent), reason: null, ref }
}

const roundHalfUp = (numerator: bigint, denominator: bigint) => (2n * numerator + denominator) / (2n * denominator)

/** Shares an amount out by weight. What rounding leaves goes to the largest remainders, so the parts add up. */
function shareOut(amount: bigint, weights: readonly bigint[]): bigint[] {
  const total = weights.reduce((sum, weight) => sum + weight, 0n)
  if (total === 0n) return weights.map(() => 0n)
  const parts = weights.map((weight) => (amount * weight) / total)
  const order = weights.map((weight, index) => ({ index, rest: (amount * weight) % total })).sort((a, b) => (a.rest === b.rest ? a.index - b.index : a.rest > b.rest ? -1 : 1))
  let left = amount - parts.reduce((sum, part) => sum + part, 0n)
  for (const { index } of order) {
    if (left === 0n) break
    parts[index]! += 1n
    left -= 1n
  }
  return parts
}

function tax(amount: bigint, { priceMode: mode, shipTo }: TaxRequest, rules: readonly ParsedRule[]): TaxedAmount {
  const units = rules.reduce((sum, rule) => sum + rule.units, 0n)
  const taxes = mode === 'exclusive'
    ? rules.map((rule) => roundHalfUp(amount * rule.units, WHOLE))
    : shareOut(roundHalfUp(amount * units, WHOLE + units), rules.map((rule) => rule.units))
  const taxMinor = taxes.reduce((sum, each) => sum + each, 0n)
  return {
    netMinor: mode === 'exclusive' ? amount : amount - taxMinor,
    taxMinor,
    evidence: rules.map((rule, index): TaxEvidence => ({
      jurisdiction: rule.country === '*' ? shipTo.country : placeOf(rule), ruleRef: rule.ref, name: rule.name ?? null, percent: rule.percent, taxMinor: String(taxes[index]!), reason: rule.reason,
    })),
  }
}

function join(parts: readonly TaxedAmount[]): TaxedAmount {
  const evidence = new Map<string, TaxEvidence>()
  for (const each of parts.flatMap((part) => part.evidence)) {
    const key = JSON.stringify([each.jurisdiction, each.ruleRef, each.name, each.percent, each.reason])
    evidence.set(key, { ...each, taxMinor: String(BigInt(evidence.get(key)?.taxMinor ?? '0') + BigInt(each.taxMinor)) })
  }
  const sum = (field: 'netMinor' | 'taxMinor') => parts.reduce((total, part) => total + part[field], 0n)
  return { netMinor: sum('netMinor'), taxMinor: sum('taxMinor'), evidence: [...evidence.values()] }
}

/**
 * A calculator from rates you keep yourself. A country or state without a rule is an error, and so is a category that no rule
 * names. Where you collect nothing, say so: `{ country: 'US', state: 'OR', collect: false, reason: 'no sales tax' }`.
 *
 * Tax is rounded per line. Delivery takes the rates of the goods, by their value, unless the place has a rule for `shipping`.
 */
export function ownRates(rates: readonly OwnRate[]): TaxCalculator {
  const rules = rates.map(parse)
  const seen = new Set<string>()
  for (const rule of rules) {
    const key = JSON.stringify([rule.country, rule.state, rule.category, rule.name, rule.from])
    if (seen.has(key)) throw new TaxCalculationError('TAX_INVALID_INPUT', `two rates for the same thing: ${rule.ref}`, { field: 'rates' })
    seen.add(key)
  }
  const categories = new Set(rules.map((rule) => rule.category))

  const rulesOf = (request: TaxRequest): ParsedRule[] => {
    const { country } = request.shipTo
    const ofCountry = rules.filter((rule) => rule.country === country)
    const written = request.shipTo.state?.trim().toUpperCase() ?? ''
    // ISO 3166-2 writes the country in front: US-NY.
    const state = (written.startsWith(`${country}-`) ? written.slice(country.length + 1) : written) || undefined
    if (state === undefined && ofCountry.some((rule) => rule.state !== undefined)) {
      throw new TaxCalculationError('TAX_ADDRESS_INVALID', `the tax in ${country} depends on the state, and the address has none`, { country, field: 'state' })
    }
    const ofState = state === undefined ? [] : ofCountry.filter((rule) => rule.state === state)
    const found = ofState.length > 0 ? ofState : ofCountry.length > 0 ? ofCountry.filter((rule) => rule.state === undefined) : rules.filter((rule) => rule.country === '*')
    // A state nobody thought of does not get the rule for the rest of the world.
    if (found.length > 0) return found
    throw new TaxCalculationError('TAX_NOT_CONFIGURED', `no tax rate for ${placeOf({ country, state })}`, { country, state: state ?? null })
  }

  /** The rules in force for a category: one for each tax of the place, the newest that has begun. */
  const inForce = (place: readonly ParsedRule[], request: TaxRequest, category: string | undefined): ParsedRule[] => {
    if (category !== undefined && !categories.has(category)) {
      throw new TaxCalculationError('TAX_CATEGORY_UNKNOWN', `no rate names the category ${category}`, { category })
    }
    const begun = place.filter((rule) => rule.from === undefined || rule.from <= request.date)
    const newest = (candidates: ParsedRule[]) => candidates.sort((a, b) => (b.from ?? '').localeCompare(a.from ?? ''))[0]
    // "We collect nothing" without a name is about every tax of the place.
    const appliesTo = (rule: ParsedRule, name: string | undefined) => rule.name === name || (rule.name === undefined && rule.reason !== null)
    const names = new Set(place.filter((rule) => rule.name !== undefined || rule.reason === null).map((rule) => rule.name))
    if (names.size === 0) names.add(undefined)
    const found = new Set<ParsedRule>()
    for (const name of names) {
      const own = begun.filter((rule) => appliesTo(rule, name))
      const rule = (category === undefined ? undefined : newest(own.filter((each) => each.category === category))) ?? newest(own.filter((each) => each.category === undefined))
      if (rule) found.add(rule)
    }
    if (found.size > 0) return [...found]
    throw new TaxCalculationError('TAX_NOT_CONFIGURED', `no tax rate for ${placeOf(place[0]!)} on ${request.date}`,
      { country: request.shipTo.country, state: place[0]!.state ?? null, date: request.date })
  }

  return (request) => {
    const place = rulesOf(request)
    const lines = request.lines.map((line) => {
      const applied = inForce(place, request, line.taxCategory ?? undefined)
      return { applied, amount: line.amountMinor, taxed: { id: line.id, ...tax(line.amountMinor, request, applied) } }
    })
    const shippingTax = (shipping: NonNullable<TaxRequest['shipping']>): TaxedAmount => {
      const category = shipping.taxCategory ?? (place.some((rule) => rule.category === 'shipping') ? 'shipping' : undefined)
      if (category !== undefined || lines.every((line) => line.amount === 0n)) return tax(shipping.amountMinor, request, inForce(place, request, category))
      const groups = new Map<string, { applied: ParsedRule[]; amount: bigint }>()
      for (const { applied, amount } of lines) {
        const key = applied.map((rule) => rules.indexOf(rule)).join()
        groups.set(key, { applied, amount: (groups.get(key)?.amount ?? 0n) + amount })
      }
      const parts = [...groups.values()], amounts = shareOut(shipping.amountMinor, parts.map((part) => part.amount))
      return join(parts.map((part, index) => tax(amounts[index]!, request, part.applied)))
    }
    return { lines: lines.map((line) => line.taxed), shipping: request.shipping && shippingTax(request.shipping), calculationRef: null }
  }
}

function fromSchedule(country: string, schedule: readonly VatScheduleEntry[]): OwnRate[] {
  const percent = (basisPoints: bigint) => `${basisPoints / 100n}.${String(basisPoints % 100n).padStart(2, '0')}`.replace(/\.?0+$/, '')
  return [
    ...schedule.map(({ effectiveFrom, value, unit }): OwnRate => ({ country, name: 'VAT', from: effectiveFrom, percent: percent(normalizeToBasisPoints(value, unit)) })),
    ...Object.entries(EU_REDUCED_RATE_MATRIX).flatMap(([category, byCountry]): OwnRate[] => {
      const basisPoints = byCountry[country]
      return basisPoints === undefined ? [] : [{ country, name: 'VAT', category, percent: percent(BigInt(basisPoints)) }]
    }),
  ]
}
/** The rates of `@openprim/tax/rates-table`, to put in your own list. Germany and France have the categories food and books. */
export const knownRates: Readonly<Record<'IL' | 'DE' | 'FR', readonly OwnRate[]>> = {
  IL: fromSchedule('IL', IL_VAT_SCHEDULE),
  DE: fromSchedule('DE', EU_VAT_SCHEDULES.DE!),
  FR: fromSchedule('FR', EU_VAT_SCHEDULES.FR!),
}
