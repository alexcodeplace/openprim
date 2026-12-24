import {
  and,
  desc,
  eq,
  exists,
  or,
  sql,
  type SQL,
} from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import type { Actor } from '@openprim/util/actor'
import { cursorAfter, readCursor } from './cursor.js'
import { OrderValidationError } from './errors.js'
import { assembleOrder, buyerOrder, loadOrdersChildrenBatch, vendorOrder } from './order-assembly.js'
import { managesOrders } from './permission.js'
import { order, orderLine, type OrdersSchema } from './schema.js'
import {
  ORDER_LIST_DEFAULT_LIMIT,
  ORDER_LIST_MAX_LIMIT,
  isOrderStatus,
  type OrderActor,
  type OrderListFilter,
  type Page,
  type StoredOrder,
  type VendorOrder,
} from './types.js'

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/** A person without `orders.manage` sees what they bought, and with `vendorId` also what that seller sold. */
function actorHasListScope(actor: OrderActor): boolean {
  return managesOrders(actor) || UUID.test(actor.userId) || actor.vendorId !== undefined
}

function resolveLimit(limit: number | undefined): number {
  const raw = limit ?? ORDER_LIST_DEFAULT_LIMIT
  if (!Number.isFinite(raw) || raw < 1) {
    return ORDER_LIST_DEFAULT_LIMIT
  }
  return Math.min(Math.floor(raw), ORDER_LIST_MAX_LIMIT)
}

function buildActorScope(q: Querier<OrdersSchema>, actor: OrderActor): SQL | undefined {
  if (managesOrders(actor)) {
    return undefined
  }

  const clauses: SQL[] = []

  // A buyer is a UUID. Somebody else, such as your staff, may have another kind of ID.
  if (UUID.test(actor.userId)) {
    clauses.push(eq(order.buyerUserId, actor.userId))
  }

  if (actor.vendorId !== undefined) {
    clauses.push(
      exists(
        q
          .select({ one: sql`1` })
          .from(orderLine)
          .where(
            and(
              eq(orderLine.orderId, order.id),
              eq(orderLine.vendorId, actor.vendorId),
            ),
          ),
      ),
    )
  }

  if (clauses.length === 0) {
    return undefined
  }

  return clauses.length === 1 ? clauses[0]! : or(...clauses)!
}

/** Postgres knows times more exactly than JavaScript, so the page before ended somewhere inside a millisecond. */
const createdAt = sql`date_trunc('milliseconds', ${order.createdAt})`

function buildCursorPredicate(cursor: string): SQL {
  const after = readCursor(cursor)
  if (!after) throw new OrderValidationError('cursor')
  return sql`(${createdAt}, ${order.id}) < (${after.createdAt.toISOString()}::timestamptz, ${after.id}::uuid)`
}

/** The newest first. What somebody sold comes as `VendorOrder`: their own part, without who bought it. */
export function listOrders(
  q: Querier<OrdersSchema>, actor: Actor & { vendorId?: undefined }, filter?: OrderListFilter,
): Promise<Page<StoredOrder>>
export function listOrders(
  q: Querier<OrdersSchema>, actor: OrderActor, filter?: OrderListFilter,
): Promise<Page<StoredOrder | VendorOrder>>
export async function listOrders(
  q: Querier<OrdersSchema>,
  actor: OrderActor,
  filter: OrderListFilter = {},
): Promise<Page<StoredOrder | VendorOrder>> {
  if (!actorHasListScope(actor)) {
    return { items: [], nextCursor: null }
  }

  if (filter.status !== undefined && !isOrderStatus(filter.status)) {
    throw new OrderValidationError('status')
  }

  const limit = resolveLimit(filter.limit)
  const actorScope = buildActorScope(q, actor)

  const predicates: SQL[] = []
  if (actorScope !== undefined) {
    predicates.push(actorScope)
  }
  if (filter.status !== undefined) {
    predicates.push(eq(order.status, filter.status))
  }
  if (filter.cursor !== undefined && filter.cursor !== null) {
    predicates.push(buildCursorPredicate(filter.cursor))
  }

  const whereClause = predicates.length === 0 ? undefined : and(...predicates)

  const rows = await q
    .select()
    .from(order)
    .where(whereClause)
    .orderBy(desc(createdAt), desc(order.id))
    .limit(limit + 1)

  const hasMore = rows.length > limit
  const pageRows = hasMore ? rows.slice(0, limit) : rows

  const orderIds = pageRows.map((row) => row.id)
  const { linesByOrderId, splitsByOrderId, stepsByOrderId } =
    await loadOrdersChildrenBatch(q, orderIds)

  const items = pageRows.map((row): StoredOrder | VendorOrder => {
    const full = assembleOrder(
      row,
      linesByOrderId.get(row.id) ?? [],
      splitsByOrderId.get(row.id) ?? [],
      stepsByOrderId.get(row.id) ?? {},
    )
    if (managesOrders(actor)) return full
    const ownPurchase = row.buyerUserId === actor.userId
    return ownPurchase || actor.vendorId === undefined ? buyerOrder(full, actor.vendorId) : vendorOrder(full, actor.vendorId)
  })

  const last = pageRows[pageRows.length - 1]
  const nextCursor =
    hasMore && last !== undefined ? cursorAfter(last) : null

  return { items, nextCursor }
}
