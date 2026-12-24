import { assertAmount } from './amount.js'
import { InvalidAmountError } from './errors.js'

/** These two have no decimals, but Stripe counts them with two: for 5 ISK it wants 500. */
export const TWO_DECIMALS_AT_STRIPE: ReadonlySet<string> = new Set(['ISK', 'UGX'])
/** These have three decimals, and Stripe takes only amounts whose last one is 0. */
const THREE_DECIMALS = new Set(['BHD', 'JOD', 'KWD', 'OMR', 'TND'])

/** The one place where our amounts become Stripe's. The currency can be in small letters, as Stripe writes it. */
export function toStripeAmount(amount: bigint, currency: string): number {
  if (typeof amount !== 'bigint') throw new InvalidAmountError('Amounts are bigint, such as 5000n', { field: 'amount', value: String(amount) })
  const code = currency.toUpperCase()
  if (THREE_DECIMALS.has(code) && amount % 10n !== 0n) {
    throw new InvalidAmountError(`Stripe takes amounts in ${code} only when their last digit is 0`, { field: 'amount', value: String(amount) })
  }
  const sent = TWO_DECIMALS_AT_STRIPE.has(code) ? amount * 100n : amount
  if (sent < 0n || sent > BigInt(Number.MAX_SAFE_INTEGER)) throw new InvalidAmountError('Invalid Stripe amount', { field: 'amount', value: String(amount) })
  return Number(sent)
}

/** Throws for a payment that Stripe can never take. */
export function checkStripeAmount(amount: bigint, currency: string): void {
  assertAmount(amount, 'a charge')
  toStripeAmount(amount, currency)
}

/** And back: what Stripe says, in our amounts. */
export function fromStripeAmount(amount: number, currency: string): bigint {
  const code = currency.toUpperCase()
  if (!Number.isSafeInteger(amount)) throw new InvalidAmountError('Invalid Stripe amount', { field: 'amount', value: String(amount) })
  if (!TWO_DECIMALS_AT_STRIPE.has(code)) return BigInt(amount)
  if (amount % 100 !== 0) throw new InvalidAmountError(`Stripe has no parts of a unit in ${code}`, { field: 'amount', value: String(amount) })
  return BigInt(amount / 100)
}
