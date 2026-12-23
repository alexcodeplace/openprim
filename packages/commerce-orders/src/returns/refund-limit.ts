import { RefundExceedsPaidError } from '../errors.js'

/** `paidMinor` is what the buyer paid for the line. Orders keep it for all of their lines or for none. */
export type LinePrice = { id: string; qty: number; lineTotal: bigint; paidMinor?: bigint | null }

/**
 * Refuses to give back more on a line than the buyer can have paid for it. When the lines know what was paid, that is exact:
 * whatever goes back above it is shipping. Otherwise a line only has its own price, because the order keeps tax and discount as
 * one amount. A share by value would refuse refunds that are right, for example with two tax rates or a coupon for one line.
 * This much is certain then: whatever goes back above the lines' own prices is tax or shipping, so for all lines together it
 * cannot be more than those two.
 */
export function assertWithinLinePrices(input: {
  orderId: string
  /** What the order cost above the prices of its lines: shipping, and the tax as far as the lines do not have it. */
  extras: bigint
  lines: readonly LinePrice[]
  refunded: (lineId: string) => bigint
  requested: (lineId: string) => bigint
}): void {
  const { orderId, extras, lines, refunded, requested } = input
  const price = (line: LinePrice) => line.paidMinor ?? line.lineTotal
  // Without the exact amount, one minor unit per piece is let through, because hosts round the tax of a piece in their own way.
  const rounding = (line: LinePrice) => (line.paidMinor ?? null) === null ? BigInt(line.qty) : 0n
  const above = (line: LinePrice, amount: bigint) => {
    const over = amount - price(line) - rounding(line)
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
        orderId, orderLineId: line.id, requested: requested(line.id), alreadyRefunded: before, paid: price(line) + (left > 0n ? left : 0n),
      })
    }
    used += more
  }
}
