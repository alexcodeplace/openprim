import { InvalidAmountError } from './errors.js'

/** Amounts are bigint in the smallest unit: `5000n` is 50.00 EUR. */
export function assertAmount(amount: unknown, what: string): asserts amount is bigint {
  if (typeof amount !== 'bigint' || amount <= 0n) {
    throw new InvalidAmountError(`${what} needs a positive amount, such as 5000n`, { value: String(amount), field: 'amount' })
  }
}

/**
 * ISO 4217 currencies without two decimals. PayPal and Morning count in hundredths, so an amount in one of these would be off by a
 * factor. PayPal takes JPY, which it handles itself.
 */
export const OTHER_DECIMALS: ReadonlySet<string> = new Set([
  'BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'UYI', 'VND', 'VUV', 'XAF', 'XOF', 'XPF',
  'BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND', 'CLF', 'UYW',
])

/** For texts that people read in an error or a log. */
export const money = (amount: bigint, currency: string): string => `${amount} ${currency.toUpperCase()}`
