import { and, asc, desc, eq, gt, inArray, lt, or } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { purchaseSession, type PurchaseDbSchema } from './schema.js'
import type { Actor } from '@openprim/util/actor'
import type { PurchaseListInput, PurchasePage, PurchaseView, PurchaseWorkPage } from './types.js'
import { view } from './rows.js'
import { integrity, safely } from './errors.js'
import * as v from './validate.js'

export async function getPurchase<S extends PurchaseDbSchema>(q: Querier<S>, actorValue: Actor, purchaseId: string): Promise<PurchaseView | null> {
  const actor = v.actor(actorValue), id = v.uuid(purchaseId, 'purchaseId')
  return safely(async () => {
    const [row] = await q.select().from(purchaseSession).where(and(eq(purchaseSession.id, id),
      actor.isAdmin ? undefined : eq(purchaseSession.buyerUserId, actor.userId))).limit(1)
    return row ? view(q, row) : null
  })
}
/** Buyer predicates apply before sorting or paging; administrative read permission does not broaden this list. */
export async function listBuyerPurchases<S extends PurchaseDbSchema>(q: Querier<S>, actorValue: Actor, input: PurchaseListInput): Promise<PurchasePage> {
  const actor = v.buyer(actorValue)
  v.object(input, 'input')
  const limit = v.integer(input.limit, 'limit', 100), cursor = v.cursor(input.cursor)
  return safely(async () => {
    const rows = await q.select().from(purchaseSession).where(and(eq(purchaseSession.buyerUserId, actor.userId),
      cursor === undefined ? undefined : or(lt(purchaseSession.createdAt, cursor.createdAt), and(eq(purchaseSession.createdAt, cursor.createdAt), lt(purchaseSession.id, cursor.id))),
    )).orderBy(desc(purchaseSession.createdAt), desc(purchaseSession.id)).limit(limit + 1)
    const selected = rows.slice(0, limit), items: PurchaseView[] = []
    for (const row of selected) items.push(await view(q, row))
    const last = selected.at(-1)
    return { items, nextCursor: rows.length > limit && last ? { id: last.id, createdAt: new Date(last.createdAt) } : null }
  })
}
/** Service work identities only; unresolved payment is not permission for a second charge request. */
export async function listPurchasesForReconciliation<S extends PurchaseDbSchema>(q: Querier<S>, input: PurchaseListInput): Promise<PurchaseWorkPage> {
  v.object(input, 'input')
  const limit = v.integer(input.limit, 'limit', 100), cursor = v.cursor(input.cursor)
  return safely(async () => {
    const rows = await q.select({ id: purchaseSession.id, orderId: purchaseSession.orderId, state: purchaseSession.state, createdAt: purchaseSession.createdAt })
      .from(purchaseSession).where(and(inArray(purchaseSession.state, ['ready', 'committed', 'unknown']),
        cursor === undefined ? undefined : or(gt(purchaseSession.createdAt, cursor.createdAt), and(eq(purchaseSession.createdAt, cursor.createdAt), gt(purchaseSession.id, cursor.id))),
      )).orderBy(asc(purchaseSession.createdAt), asc(purchaseSession.id)).limit(limit + 1)
    const selected = rows.slice(0, limit), last = selected.at(-1)
    return { items: selected.map(row => {
      integrity(row.orderId !== null && (row.state === 'ready' || row.state === 'committed' || row.state === 'unknown'))
      return { purchaseId: row.id, orderId: row.orderId, state: row.state }
    }), nextCursor: rows.length > limit && last ? { id: last.id, createdAt: new Date(last.createdAt) } : null }
  })
}

/** Read the buyer's original operation when its preparation reply did not deliver an ID. */
export async function getBuyerPurchaseByOperation<S extends PurchaseDbSchema>(q: Querier<S>, actorValue: Actor, operationValue: string): Promise<PurchaseView | null> {
  const actor = v.buyer(actorValue), operationId = v.id(operationValue, 'operationId')
  return safely(async () => {
    const [row] = await q.select().from(purchaseSession)
      .where(and(eq(purchaseSession.buyerUserId, actor.userId), eq(purchaseSession.operationId, operationId))).limit(1)
    return row ? view(q, row) : null
  })
}
