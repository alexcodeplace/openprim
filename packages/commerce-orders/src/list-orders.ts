import {
  and,
  desc,
  eq,
  exists,
  lt,
  or,
  sql,
  type SQL,
} from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import type { Actor } from '@openprim/util/actor'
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

const CURSOR_SEP = '|'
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

function encodeCursor(createdAt: Date, id: string): string {
  return `${createdAt.toISOString()}${CURSOR_SEP}${id}`
}

function decodeCursor(cursor: string): { createdAt: Date; id: string } {
  const sep = cursor.lastIndexOf(CURSOR_SEP)
  if (sep <= 0) {
    throw new OrderValidationError('cursor')
  }
  const createdAtRaw = cursor.slice(0, sep)
  const id = cursor.slice(sep + 1)
  const createdAt = new Date(createdAtRaw)
  if (Number.isNaN(createdAt.getTime()) || !UUID.test(id)) {
    throw new OrderValidationError('cursor')
  }
  return { createdAt, id }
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

function buildCursorPredicate(cursor: string): SQL {
  const { createdAt, id } = decodeCursor(cursor)
  return or(
    lt(order.createdAt, createdAt),
    and(eq(order.createdAt, createdAt), lt(order.id, id)),
  )!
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
  if (filter.cursor !== undefined) {
    predicates.push(buildCursorPredicate(filter.cursor))
  }

  const whereClause = predicates.length === 0 ? undefined : and(...predicates)

  const rows = await q
    .select()
    .from(order)
    .where(whereClause)
    .orderBy(desc(order.createdAt), desc(order.id))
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
    hasMore && last !== undefined ? encodeCursor(last.createdAt, last.id) : null

  return { items, nextCursor }
}
