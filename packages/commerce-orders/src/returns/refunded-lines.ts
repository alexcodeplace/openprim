import { and, eq, inArray } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { order, orderLine, refundIntent, type OrdersSchema } from '../schema.js'

/**
 * How far the refund of a line has come. `full`: every unit was refunded for at least nine tenths of what the buyer paid, or
 * the whole order was. `pending`: that will be so once a refund under way succeeds. `partial`: something was refunded, but less.
 */
export type LineRefundState = 'none' | 'partial' | 'pending' | 'full'

/** Read it under a lock on the order before delivering something, because a refund starts by locking the order. */
export async function lineRefundStates<S extends OrdersSchema>(q: Querier<S>, orderId: string): Promise<Map<string, LineRefundState>> {
  const [row] = await q.select({ status: order.status, total: order.total, subtotal: order.subtotal, discount: order.discount, shipping: order.shipping })
    .from(order).where(eq(order.id, orderId))
  if (!row) return new Map()
  const lines = await q.select({ id: orderLine.id, qty: orderLine.qty, lineTotal: orderLine.lineTotal, paidMinor: orderLine.paidMinor }).from(orderLine).where(eq(orderLine.orderId, orderId))
  const all = await q.select({ amount: refundIntent.amount, status: refundIntent.status, lines: refundIntent.lines }).from(refundIntent)
    .where(and(eq(refundIntent.orderId, orderId), inArray(refundIntent.status, ['pending', 'executed'])))
  const executed = all.filter((refund) => refund.status === 'executed')

  const covers = (refunds: typeof all, line: (typeof lines)[number]): boolean => {
    if (row.total > 0n && refunds.reduce((sum, refund) => sum + refund.amount, 0n) >= row.total) return true
    const parts = refunds.flatMap((refund) => refund.lines?.[line.id] ?? [])
    const amount = parts.reduce((sum, part) => sum + BigInt(part.amount), 0n)
    // Without the exact amount: the price with its share of order-level tax. Hosts round tax in their own way, so this is not
    // exact. The discount is left out, because it may have been for another line.
    const paid = line.paidMinor ?? (row.subtotal === 0n ? 0n : line.lineTotal * (row.total - row.shipping + row.discount) / row.subtotal)
    return amount > 0n && parts.reduce((sum, part) => sum + part.qty, 0) >= line.qty && amount * 10n >= paid * 9n
  }
  return new Map(lines.map((line): [string, LineRefundState] => {
    if (row.status === 'refunded' || covers(executed, line)) return [line.id, 'full']
    if (covers(all, line)) return [line.id, 'pending']
    // A refund claimed without lines may have been for any of them.
    return [line.id, all.some((refund) => refund.lines === null || refund.lines[line.id] !== undefined) ? 'partial' : 'none']
  }))
}
