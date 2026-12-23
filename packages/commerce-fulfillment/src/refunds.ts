import { and, eq, sql } from 'drizzle-orm'
import { lineRefundStates, order, orderLine, refundedUnits } from '@openprim/commerce-orders'
import type { PostgresTransaction, Querier, Transaction } from '@openprim/db'
import { DownloadRefundedError, VoucherRefundedError } from './errors.js'
import { voucher as vouchers, type FulfillmentDbSchema, type FulfillmentSchema } from './schema.js'
import type { Voucher } from './types.js'

/**
 * A refund says how many units of a line it was for, and not which vouchers. So any of them can be used until as many are
 * redeemed as were not refunded.
 */
export async function assertVoucherNotRefunded(tx: Transaction<FulfillmentSchema>, voucher: Voucher): Promise<void> {
  const q = tx as unknown as PostgresTransaction<FulfillmentDbSchema>
  // A refund locks the order first too: it either waits for this, or is seen below. So do two vouchers of one line.
  await q.select({ id: order.id }).from(order).where(eq(order.id, voucher.orderId)).for('update')
  const lines = await refundedUnits(q, voucher.orderId)
  const line = lines.get(voucher.lineId)
  if (!line) {
    // A voucher with a line ID of your own ends with the whole order.
    const all = [...lines.values()]
    if (all.length > 0 && all.every((item) => item.refunded + item.underWay >= item.qty)) {
      throw new VoucherRefundedError(voucher.id, all.some((item) => item.refunded < item.qty))
    }
    return
  }
  const { qty, refunded, underWay } = line
  if (refunded + underWay === 0) return

  const [count] = await q.select({
    issued: sql<number>`count(*)::int`,
    redeemed: sql<number>`(count(*) FILTER (WHERE ${vouchers.state} = 'REDEEMED'))::int`,
  }).from(vouchers).where(and(eq(vouchers.orderId, voucher.orderId), eq(vouchers.lineId, voucher.lineId)))
  const { issued, redeemed } = count!
  // Fewer vouchers than units: the rest was refunded before the delivery, and these are the ones that are still owed.
  const left = (gone: number) => Math.floor(Math.max(issued, qty) * (qty - gone) / qty) - redeemed
  if (left(refunded + underWay) <= 0) throw new VoucherRefundedError(voucher.id, left(refunded) > 0)
}

/** A download stays open as long as one of the lines it was bought with was not refunded in full. One with an item ID of your own ends with the whole order. */
export async function assertDownloadNotRefunded(
  querier: Querier<FulfillmentSchema>,
  grant: { id: string; orderId: string; itemId: string },
): Promise<void> {
  const q = querier as unknown as Querier<FulfillmentDbSchema>
  const states = await lineRefundStates(q, grant.orderId)
  const lines = await q.select({ id: orderLine.id }).from(orderLine)
    .where(and(eq(orderLine.orderId, grant.orderId), sql`${orderLine.variantId}::text = ${grant.itemId}`))
  const refunds = lines.length > 0 ? lines.map((line) => states.get(line.id)) : [...states.values()]
  if (refunds.length > 0 && refunds.every((state) => state === 'full' || state === 'pending')) {
    throw new DownloadRefundedError(grant.id, refunds.includes('pending'))
  }
}
