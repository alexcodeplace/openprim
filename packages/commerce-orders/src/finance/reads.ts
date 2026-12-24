import { and, asc, eq, gt, inArray, or } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { cursorAfter } from '../cursor.js'
import type { OrderActor } from '../types.js'
import { order } from '../schema.js'
import { orderFinance, orderFinanceItem, orderFinanceRefund, orderFinanceRefundItem, type OrderFinanceSchema } from './schema.js'
import { ACTIVE_REFUNDS, financeView, integrity, refundView } from './rows.js'
import { safely } from './errors.js'
import type { ListUnresolvedOrderRefundsInput, OrderFinance, OrderFinanceRefund, UnresolvedOrderRefundsPage } from './types.js'
import * as validate from './validate.js'

/** Full tender and beneficiary allocations are administrative; buyer/vendor views use their narrower owners. */
export async function getOrderFinance<S extends OrderFinanceSchema>(q: Querier<S>, actorInput: OrderActor, orderIdValue: string): Promise<OrderFinance | null> {
  const actor = validate.actor(actorInput), orderId = validate.uuid(orderIdValue, 'orderId')
  if (!actor.isAdmin) return null
  return safely(async () => {
    const [row] = await q.select({ finance: orderFinance, managed: order.financeManaged }).from(orderFinance)
      .innerJoin(order, eq(order.id, orderFinance.orderId)).where(eq(orderFinance.orderId, orderId)).limit(1)
    if (!row) return null
    integrity(row.managed)
    return financeView(q, row.finance)
  })
}
/** Refund views expose outcome amounts, never account credentials or dispatch keys. */
export async function getOrderRefund<S extends OrderFinanceSchema>(q: Querier<S>, actorInput: OrderActor, refundIdValue: string): Promise<OrderFinanceRefund | null> {
  const actor = validate.actor(actorInput), refundId = validate.uuid(refundIdValue, 'refundId')
  return safely(async () => {
    const [row] = await q.select({ refund: orderFinanceRefund, buyerUserId: order.buyerUserId }).from(orderFinanceRefund)
      .innerJoin(order, eq(order.id, orderFinanceRefund.orderId)).where(eq(orderFinanceRefund.id, refundId)).limit(1)
    if (!row) return null
    if (!actor.isAdmin && (actor.userId === undefined || actor.userId !== row.buyerUserId)) {
      if (actor.vendorId === undefined) return null
      const items = await q.select({ vendorId: orderFinanceItem.vendorId, foundId: orderFinanceItem.itemId }).from(orderFinanceRefundItem)
        .leftJoin(orderFinanceItem, and(eq(orderFinanceItem.orderId, row.refund.orderId), eq(orderFinanceItem.itemId, orderFinanceRefundItem.itemId)))
        .where(eq(orderFinanceRefundItem.refundId, refundId))
      if (!items.length || items.some(item => item.foundId === null || item.vendorId !== actor.vendorId)) return null
    }
    return refundView(q, row.refund)
  })
}
/** Bounded service work selection; this function never dispatches a provider call. */
export async function listUnresolvedOrderRefunds<S extends OrderFinanceSchema>(q: Querier<S>, input: ListUnresolvedOrderRefundsInput): Promise<UnresolvedOrderRefundsPage> {
  validate.object(input, 'input')
  const limit = validate.integer(input.limit, 'limit', 100), cursor = validate.cursor(input.cursor)
  return safely(async () => {
    const rows = await q.select({ id: orderFinanceRefund.id, orderId: orderFinanceRefund.orderId,
      state: orderFinanceRefund.state, createdAt: orderFinanceRefund.createdAt }).from(orderFinanceRefund)
      .where(and(inArray(orderFinanceRefund.state, [...ACTIVE_REFUNDS]), cursor === undefined ? undefined : or(
        gt(orderFinanceRefund.createdAt, cursor.createdAt), and(eq(orderFinanceRefund.createdAt, cursor.createdAt), gt(orderFinanceRefund.id, cursor.id)),
      ))).orderBy(asc(orderFinanceRefund.createdAt), asc(orderFinanceRefund.id)).limit(limit + 1)
    const selected = rows.slice(0, limit), last = selected.at(-1)
    return { items: selected.map(row => ({ refundId: row.id, orderId: row.orderId, state: row.state })),
      nextCursor: rows.length > limit && last ? cursorAfter(last) : null }
  })
}
