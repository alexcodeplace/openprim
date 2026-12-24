import { and, asc, eq } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction, type Querier, type TransactionalDatabase } from '@openprim/db'
import type { Actor } from '@openprim/util/actor'
import type { Caller } from '../caller.js'
import { connectInvoiceIssuer, getInvoiceIssuer, listInvoiceIssuers, invoiceIssuerConnection,
  type ConnectInvoiceIssuerInput, type InvoiceIssuerKeyring, type InvoiceIssuerVerifier, type InvoiceIssuer,
  type InvoiceIssuerListInput, type InvoiceIssuerPage } from '@openprim/invoicing/issuers'
import { ownedVendor, now } from '../settlement/rows.js'
import { marketplaceInvoiceSelection, marketplaceInvoiceCurrent, type MarketplaceDocumentsSchema } from './schema.js'
import type { MarketplaceInvoiceScope, MarketplaceIssuerAudience, SelectSellerInvoiceIssuerInput, SellerInvoiceSelection } from './types.js'
import { MarketplaceDocumentError, safely, integrity, stored } from './errors.js'
import { issuerScope } from './keys.js'
import * as v from './validate.js'
import * as capture from './capture.js'

export type SelectionRow = typeof marketplaceInvoiceSelection.$inferSelect
export async function checkedIssuer<S extends MarketplaceDocumentsSchema>(q: Querier<S>, scope: MarketplaceInvoiceScope, vendorId: string | null,
  id: string, currency: string, language: string, lock: boolean, active: boolean): Promise<InvoiceIssuer> {
  const owner = issuerScope(scope, vendorId)
  if (lock) {
    const [row] = await q.select({ id: invoiceIssuerConnection.id }).from(invoiceIssuerConnection)
      .where(and(eq(invoiceIssuerConnection.id, id), eq(invoiceIssuerConnection.ownerRef, owner.ownerRef))).for('update')
    if (!row) throw new MarketplaceDocumentError('MARKETPLACE_DOCUMENT_NOT_FOUND')
  }
  const issuer = await getInvoiceIssuer(q, owner, id)
  if (!issuer) throw new MarketplaceDocumentError('MARKETPLACE_DOCUMENT_NOT_FOUND')
  if ((active && !issuer.active) || !issuer.currencies.includes(currency) || !issuer.languages.includes(language)) throw new MarketplaceDocumentError('MARKETPLACE_DOCUMENT_UNCONFIGURED')
  return issuer
}
async function ownerScope<S extends MarketplaceDocumentsSchema>(q: Querier<S>, scope: MarketplaceInvoiceScope, caller: Caller, audience: MarketplaceIssuerAudience) {
  if (audience === 'platform') {
    if (!caller.isAdmin) throw new MarketplaceDocumentError('MARKETPLACE_DOCUMENT_FORBIDDEN')
    return issuerScope(scope, null)
  }
  const seller = await ownedVendor(q, v.uuid(caller.userId, 'actor.userId'))
  if (!seller) throw new MarketplaceDocumentError('MARKETPLACE_DOCUMENT_NOT_FOUND')
  return issuerScope(scope, seller.id)
}
export async function connectMarketplaceInvoiceIssuer<S extends MarketplaceDocumentsSchema>(db: TransactionalDatabase<S>, scopeValue: MarketplaceInvoiceScope,
  actor: Actor, audienceValue: MarketplaceIssuerAudience, keyring: InvoiceIssuerKeyring, verifier: InvoiceIssuerVerifier, input: ConnectInvoiceIssuerInput): Promise<InvoiceIssuer> {
  const scope = v.scope(scopeValue), caller = v.actor(actor), audience = v.audience(audienceValue)
  const ring = capture.keyring(keyring), provider = capture.verifier(verifier), request = capture.connection(input)
  return safely(async () => connectInvoiceIssuer(db, await ownerScope(db, scope, caller, audience), ring, provider, request))
}
export async function listMarketplaceInvoiceIssuers<S extends MarketplaceDocumentsSchema>(q: Querier<S>, scopeValue: MarketplaceInvoiceScope,
  actor: Actor, audienceValue: MarketplaceIssuerAudience, input: InvoiceIssuerListInput): Promise<InvoiceIssuerPage> {
  const scope = v.scope(scopeValue), caller = v.actor(actor), audience = v.audience(audienceValue)
  v.object(input, 'input')
  const limit = v.limit(input.limit), cursor = input.cursor === undefined ? undefined : { id: v.uuid(input.cursor.id, 'cursor.id'), createdAt: v.date(input.cursor.createdAt, 'cursor.createdAt') }
  return safely(async () => listInvoiceIssuers(q, await ownerScope(q, scope, caller, audience), { limit, ...(cursor ? { cursor } : {}) }))
}
export async function selectionView(row: SelectionRow): Promise<SellerInvoiceSelection> {
  const source = stored(() => ({ marketplaceKey: v.scope(row).marketplaceKey, vendorId: v.uuid(row.vendorId, 'vendorId'),
    ownerUserId: v.uuid(row.ownerUserId, 'ownerUserId'), input: v.selection(row) }))
  integrity(row.requestHash === await v.hash(source))
  return { id: v.uuid(row.id, 'id'), vendorId: row.vendorId, issuerId: row.issuerId, currency: row.currency, language: row.language, createdAt: v.date(row.createdAt, 'createdAt') }
}
export async function selectSellerInvoiceIssuer<S extends MarketplaceDocumentsSchema>(tx: PostgresTransaction<S>, scopeValue: MarketplaceInvoiceScope,
  actor: Actor, value: SelectSellerInvoiceIssuerInput): Promise<SellerInvoiceSelection> {
  getTransactionIdentity(tx)
  const scope = v.scope(scopeValue), caller = v.person(actor), input = v.selection(value)
  return safely(() => tx.transaction(async scoped => {
    const seller = await ownedVendor(scoped, caller.userId, true)
    if (!seller) throw new MarketplaceDocumentError('MARKETPLACE_DOCUMENT_NOT_FOUND')
    const requestHash = await v.hash({ ...scope, vendorId: seller.id, ownerUserId: caller.userId, input })
    const predicate = and(eq(marketplaceInvoiceSelection.vendorId, seller.id), eq(marketplaceInvoiceSelection.marketplaceKey, scope.marketplaceKey), eq(marketplaceInvoiceSelection.operationId, input.operationId))
    const [prior] = await scoped.select().from(marketplaceInvoiceSelection).where(predicate).limit(1)
    if (prior) {
      if (prior.requestHash !== requestHash) throw new MarketplaceDocumentError('MARKETPLACE_DOCUMENT_CONFLICT')
      return selectionView(prior)
    }
    if (seller.status === 'suspended') throw new MarketplaceDocumentError('MARKETPLACE_DOCUMENT_FORBIDDEN')
    await checkedIssuer(scoped, scope, seller.id, input.issuerId, input.currency, input.language, true, true)
    const [created] = await scoped.insert(marketplaceInvoiceSelection).values({ ...scope, ...input, vendorId: seller.id,
      ownerUserId: caller.userId, requestHash, createdAt: await now(scoped) }).returning()
    integrity(created !== undefined && created.requestHash === requestHash && created.issuerId === input.issuerId)
    const [current] = await scoped.insert(marketplaceInvoiceCurrent).values({ vendorId: seller.id, marketplaceKey: scope.marketplaceKey,
      currency: input.currency, selectionId: created.id }).onConflictDoUpdate({ target: [marketplaceInvoiceCurrent.vendorId, marketplaceInvoiceCurrent.marketplaceKey, marketplaceInvoiceCurrent.currency], set: { selectionId: created.id } }).returning()
    integrity(current?.selectionId === created.id)
    return selectionView(created)
  }))
}
export async function getSellerInvoiceSelections<S extends MarketplaceDocumentsSchema>(q: Querier<S>, scopeValue: MarketplaceInvoiceScope, actor: Actor): Promise<SellerInvoiceSelection[]> {
  const scope = v.scope(scopeValue), caller = v.person(actor)
  return safely(async () => {
    const seller = await ownedVendor(q, caller.userId)
    if (!seller) return []
    const rows = await q.select({ selection: marketplaceInvoiceSelection, currency: marketplaceInvoiceCurrent.currency }).from(marketplaceInvoiceCurrent)
      .innerJoin(marketplaceInvoiceSelection, eq(marketplaceInvoiceSelection.id, marketplaceInvoiceCurrent.selectionId))
      .where(and(eq(marketplaceInvoiceCurrent.vendorId, seller.id), eq(marketplaceInvoiceCurrent.marketplaceKey, scope.marketplaceKey)))
      .orderBy(asc(marketplaceInvoiceCurrent.currency)).limit(33)
    integrity(rows.length <= 32)
    const result: SellerInvoiceSelection[] = []
    for (const row of rows) {
      integrity(row.selection.currency === row.currency && row.selection.vendorId === seller.id && row.selection.ownerUserId === caller.userId && row.selection.marketplaceKey === scope.marketplaceKey)
      result.push(await selectionView(row.selection))
    }
    return result
  })
}
