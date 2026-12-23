import { orderAmount } from './copy-new-order.js'
import { OrderIntegrityError } from './errors.js'
import type { NewOrderLine, NewVendorSplit } from './types.js'

export function assertOrderIntegrity(o: {
  subtotal: bigint
  shipping?: bigint
  tax: bigint
  discount: bigint
  total: bigint
  shippingTaxMinor?: bigint
  lines: Pick<NewOrderLine, 'lineTotal' | 'paidMinor' | 'taxMinor'>[]
  splits: Pick<NewVendorSplit, 'amount'>[]
}): void {
  let lineSum = 0n
  for (const line of o.lines) {
    lineSum += line.lineTotal
  }
  if (lineSum !== o.subtotal) {
    throw new OrderIntegrityError('lines')
  }

  const shipping = o.shipping === undefined ? 0n : orderAmount(o.shipping, 'shipping')
  if (o.subtotal + shipping + o.tax - o.discount !== o.total) {
    throw new OrderIntegrityError('total')
  }

  const shippingTax = o.shippingTaxMinor ?? 0n
  const sumOf = (field: 'paidMinor' | 'taxMinor') => o.lines.some((line) => line[field] !== undefined)
    ? o.lines.reduce((sum, line) => sum + (line[field] ?? 0n), 0n) : undefined
  const [paid, tax] = [sumOf('paidMinor'), sumOf('taxMinor')]
  if (shippingTax > o.tax || (tax !== undefined && tax + shippingTax !== o.tax)) {
    throw new OrderIntegrityError('tax')
  }
  // A line that costs more than its price and tax would hide a mistake on another line, and raise what can be refunded.
  if (paid !== undefined && (paid + shipping + shippingTax !== o.total
    || o.lines.some((line) => (line.paidMinor ?? 0n) > line.lineTotal + (line.taxMinor ?? o.tax)))) {
    throw new OrderIntegrityError('paid')
  }

  let splitSum = 0n
  for (const split of o.splits) {
    splitSum += split.amount
  }
  if (splitSum !== o.total) {
    throw new OrderIntegrityError('splits')
  }
}
