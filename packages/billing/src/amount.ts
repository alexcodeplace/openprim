import { InvalidAmountError } from './errors.js'

/** Amounts are bigint in the smallest unit: `5000n` is 50.00 EUR. */
export function assertAmount(amount: unknown, what: string): asserts amount is bigint {
  if (typeof amount !== 'bigint' || amount <= 0n) {
    throw new InvalidAmountError(`${what} needs a positive amount, such as 5000n`, { value: String(amount), field: 'amount' })
  }
}

/** For texts that people read in an error or a log. */
export const money = (amount: bigint, currency: string): string => `${amount} ${currency.toUpperCase()}`
