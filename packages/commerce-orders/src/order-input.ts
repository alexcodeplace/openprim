import type { NewOrder, NewOrderLine, NewVendorSplit } from './types.js'

/** Give `unitPrice`, or only `lineTotal` for a price that the pieces don't divide. `currency` is the one of the order. */
export type OrderInputLine = Omit<NewOrderLine, 'unitPrice' | 'lineTotal' | 'currency'> & { currency?: string }
  & ({ unitPrice: bigint; lineTotal?: bigint } | { unitPrice?: undefined; lineTotal: bigint })

/** What `createOrder` takes. It works out the sums you leave out, and compares the ones you give. `total` is what the buyer saw. */
export type OrderInput = Omit<NewOrder, 'subtotal' | 'tax' | 'discount' | 'lines' | 'splits'> & {
  lines: OrderInputLine[]
  /** The sum of the lines. */
  subtotal?: bigint
  /** The taxes of the lines and of the shipping, or 0 when they have none. */
  tax?: bigint
  discount?: bigint
  /** Everything is for the platform. Needed as soon as a line has a `vendorId`. */
  splits?: NewVendorSplit[]
  /** The money is there already, so the order starts as `paid`. `chargeRef` is the payment at the provider. */
  paid?: { chargeRef: string }
}

/**
 * Fills in the sums. What has the wrong type stays as it is, because `copyNewOrder` checks every field after this. `rounded` are the
 * lines whose price per piece is only the nearest one.
 */
export function completeOrder(input: OrderInput): { order: NewOrder; rounded: ReadonlySet<number> } {
  const rounded = new Set<number>()
  if (!input || typeof input !== 'object' || !Array.isArray(input.lines)) return { order: input as unknown as NewOrder, rounded }
  const lines = Array.from(input.lines, (value, index) => {
    if (!value || typeof value !== 'object') return value as unknown as NewOrderLine
    const line = { ...value, currency: value.currency ?? input.currency } as NewOrderLine
    if (!Number.isSafeInteger(line.qty) || line.qty < 1) return line
    const { unitPrice, lineTotal } = value
    if (lineTotal === undefined && typeof unitPrice === 'bigint') line.lineTotal = unitPrice * BigInt(line.qty)
    if (unitPrice === undefined && typeof lineTotal === 'bigint') {
      line.unitPrice = lineTotal / BigInt(line.qty)
      rounded.add(index)
    }
    return line
  })
  const sum = (field: 'lineTotal' | 'taxMinor') => lines.reduce((all, line) => all + amount(line?.[field]), 0n)
  const { subtotal = sum('lineTotal'), tax = sum('taxMinor') + amount(input.shippingTaxMinor), discount = 0n } = input
  // With sellers, nobody guesses who gets what.
  const platform: NewVendorSplit[] | undefined = lines.some((line) => line?.vendorId) ? undefined : [{ vendorId: null, amount: input.total, funder: 'platform' }]
  return { order: { ...input, lines, subtotal, tax, discount, splits: input.splits ?? platform! }, rounded }
}

const amount = (value: unknown): bigint => typeof value === 'bigint' ? value : 0n
