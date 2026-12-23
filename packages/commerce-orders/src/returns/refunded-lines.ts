import { and, eq, inArray } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { order, orderLine, refundIntent, type OrdersSchema } from '../schema.js'

/**
 * How far the refund of a line has come. `full`: every unit was refunded for at least nine tenths of what the buyer paid, or
 * the whole order was. `pending`: that will be so once a refund under way succeeds. `partial`: something was refunded, but less.
 */
export type LineRefundState = 'none' | 'partial' | 'pending' | 'full'

/** How many units of a line were given back. */
export interface RefundedUnits {
  /** What the buyer bought. */
  qty: number
  refunded: number
  /** Units that will be refunded too once refunds under way succeed. */
  underWay: number
}

async function read<S extends OrdersSchema>(q: Querier<S>, orderId: string) {
  const [row] = await q.select({ status: order.status, total: order.total, subtotal: order.subtotal, discount: order.discount, shipping: order.shipping })
    .from(order).where(eq(order.id, orderId))
  if (!row) return []
  const lines = await q.select({ id: orderLine.id, qty: orderLine.qty, lineTotal: orderLine.lineTotal, paidMinor: orderLine.paidMinor }).from(orderLine).where(eq(orderLine.orderId, orderId))
  const all = await q.select({ amount: refundIntent.amount, status: refundIntent.status, lines: refundIntent.lines }).from(refundIntent)
    .where(and(eq(refundIntent.orderId, orderId), inArray(refundIntent.status, ['pending', 'executed'])))
  const executed = all.filter((refund) => refund.status === 'executed')

  /** As many units as the refunds name, as far as they gave back nine tenths of what the buyer paid for each. */
  const units = (refunds: typeof all, line: (typeof lines)[number]): number => {
    if (row.total > 0n && refunds.reduce((sum, refund) => sum + refund.amount, 0n) >= row.total) return line.qty
    const parts = refunds.flatMap((refund) => refund.lines?.[line.id] ?? [])
    const amount = parts.reduce((sum, part) => sum + BigInt(part.amount), 0n)
    if (amount <= 0n) return 0
    // Without the exact amount: a line alone in its order cost what the order did. Otherwise the price with its share of
    // order-level tax. Hosts round tax in their own way, so this is not exact. The discount is left out, because it may have
    // been for another line.
    const paid = line.paidMinor ?? (lines.length === 1 ? row.total - row.shipping
      : row.subtotal === 0n ? 0n : line.lineTotal * (row.total - row.shipping + row.discount) / row.subtotal)
    const worth = paid > 0n ? Number(amount * 10n * BigInt(line.qty) / (paid * 9n)) : line.qty
    return Math.min(line.qty, parts.reduce((sum, part) => sum + part.qty, 0), worth)
  }
  return lines.map((line) => {
    const refunded = row.status === 'refunded' ? line.qty : units(executed, line)
    return {
      id: line.id, qty: line.qty, refunded, underWay: Math.max(0, units(all, line) - refunded),
      // A refund claimed without lines may have been for any of them.
      named: all.some((refund) => refund.lines === null || refund.lines[line.id] !== undefined),
    }
  })
}

/** Read it under a lock on the order before delivering something, because a refund starts by locking the order. */
export async function lineRefundStates<S extends OrdersSchema>(q: Querier<S>, orderId: string): Promise<Map<string, LineRefundState>> {
  return new Map((await read(q, orderId)).map(({ id, qty, refunded, underWay, named }): [string, LineRefundState] =>
    [id, refunded >= qty ? 'full' : refunded + underWay >= qty ? 'pending' : named ? 'partial' : 'none']))
}

/** The same in units, for lines of which a part was given back. Empty for an order that is not here. */
export async function refundedUnits<S extends OrdersSchema>(q: Querier<S>, orderId: string): Promise<Map<string, RefundedUnits>> {
  return new Map((await read(q, orderId)).map(({ id, qty, refunded, underWay }): [string, RefundedUnits] => [id, { qty, refunded, underWay }]))
}
