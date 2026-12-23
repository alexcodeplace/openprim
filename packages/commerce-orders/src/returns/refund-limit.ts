import { RefundExceedsPaidError } from '../errors.js'

/**
 * Refuses to give back more on a line than the buyer can have paid for it. What a line cost is not known exactly: an order keeps
 * tax and discount as one amount for all lines, and shipping has no line of its own. A share by value would refuse refunds that
 * are right, for example with two tax rates or a coupon for one line. This much is certain: whatever goes back above the lines'
 * own prices is tax or shipping, so for all lines together it cannot be more than those two.
 */
export function assertWithinLinePrices(input: {
  orderId: string
  /** The order's tax and shipping. */
  extras: bigint
  lines: readonly { id: string; qty: number; lineTotal: bigint }[]
  refunded: (lineId: string) => bigint
  requested: (lineId: string) => bigint
}): void {
  const { orderId, extras, lines, refunded, requested } = input
  // One minor unit per piece is let through, because hosts round the tax of a piece in their own way.
  const above = (line: (typeof lines)[number], amount: bigint) => {
    const over = amount - line.lineTotal - BigInt(line.qty)
    return over > 0n ? over : 0n
  }
  let used = lines.reduce((sum, line) => sum + above(line, refunded(line.id)), 0n)
  for (const line of lines) {
    const before = refunded(line.id)
    const more = above(line, before + requested(line.id)) - above(line, before)
    // An order that gave too much back earlier can still refund its other lines.
    if (more > 0n && used + more > extras) {
      const left = extras - used + above(line, before)
      throw new RefundExceedsPaidError({
        orderId, orderLineId: line.id, requested: requested(line.id), alreadyRefunded: before, paid: line.lineTotal + (left > 0n ? left : 0n),
      })
    }
    used += more
  }
}
