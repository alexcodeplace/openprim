import { and, desc, eq, lt, or } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import type { Actor } from '@openprim/util/actor'
import type { Caller } from '../caller.js'
import { marketplaceInvoiceDocument, type MarketplaceDocumentsSchema } from './schema.js'
import type { MarketplaceInvoiceScope, MarketplaceDocument, MarketplaceDocumentListInput, MarketplaceDocumentPage } from './types.js'
import { mappingView } from './rows.js'
import { safely } from './errors.js'
import * as v from './validate.js'

function visible(scope: MarketplaceInvoiceScope, actor: Caller) {
  return and(eq(marketplaceInvoiceDocument.marketplaceKey, scope.marketplaceKey), actor.isAdmin ? undefined
    : or(eq(marketplaceInvoiceDocument.buyerUserId, actor.userId), eq(marketplaceInvoiceDocument.sellerOwnerUserId, actor.userId)))
}
export async function getMarketplaceDocument<S extends MarketplaceDocumentsSchema>(q: Querier<S>, scopeValue: MarketplaceInvoiceScope,
  actorValue: Actor, idValue: string): Promise<MarketplaceDocument | null> {
  const scope = v.scope(scopeValue), actor = v.actor(actorValue), id = v.uuid(idValue, 'id')
  return safely(async () => {
    const [mapping] = await q.select().from(marketplaceInvoiceDocument).where(and(eq(marketplaceInvoiceDocument.id, id), visible(scope, actor))).limit(1)
    return mapping ? mappingView(q, mapping) : null
  })
}
export async function listMarketplaceDocuments<S extends MarketplaceDocumentsSchema>(q: Querier<S>, scopeValue: MarketplaceInvoiceScope,
  actorValue: Actor, input: MarketplaceDocumentListInput): Promise<MarketplaceDocumentPage> {
  const scope = v.scope(scopeValue), actor = v.actor(actorValue)
  v.object(input, 'input')
  const limit = v.limit(input.limit), purchaseId = input.purchaseId === undefined ? undefined : v.uuid(input.purchaseId, 'purchaseId')
  const cursor = input.cursor === undefined ? undefined : { id: v.uuid(input.cursor.id, 'cursor.id'), createdAt: v.date(input.cursor.createdAt, 'cursor.createdAt') }
  return safely(async () => {
    const rows = await q.select().from(marketplaceInvoiceDocument).where(and(visible(scope, actor),
      purchaseId === undefined ? undefined : eq(marketplaceInvoiceDocument.purchaseId, purchaseId), cursor === undefined ? undefined
        : or(lt(marketplaceInvoiceDocument.createdAt, cursor.createdAt), and(eq(marketplaceInvoiceDocument.createdAt, cursor.createdAt), lt(marketplaceInvoiceDocument.id, cursor.id)))))
      .orderBy(desc(marketplaceInvoiceDocument.createdAt), desc(marketplaceInvoiceDocument.id)).limit(limit + 1)
    const selected = rows.slice(0, limit), last = selected.at(-1), items: MarketplaceDocument[] = []
    for (const row of selected) items.push(await mappingView(q, row))
    return { items, nextCursor: rows.length > limit && last ? { id: last.id, createdAt: new Date(last.createdAt) } : null }
  })
}
