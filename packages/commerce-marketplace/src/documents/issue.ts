import type { TransactionalDatabase } from '@openprim/db'
import type { Actor } from '@openprim/util/actor'
import { issuePreparedInvoiceDocument, reconcilePreparedInvoiceDocument, type InvoiceDocumentRuntime } from '@openprim/invoicing/documents'
import type { MarketplaceDocumentsSchema } from './schema.js'
import type { MarketplaceDocumentDependencies, MarketplaceDocumentIssueResult, MarketplaceDocument } from './types.js'
import { issuerScope } from './keys.js'
import { verifyMappedSource } from './prepare.js'
import { mappingView } from './rows.js'
import { safely } from './errors.js'
import * as capture from './capture.js'
import * as v from './validate.js'

/** Validate under source locks, then leave SQL before delegating any external issuance. */
export async function issueMarketplaceDocument<S extends MarketplaceDocumentsSchema>(db: TransactionalDatabase<S>, depsValue: MarketplaceDocumentDependencies<S>,
  serviceActor: Actor, runtimeValue: InvoiceDocumentRuntime, idValue: string): Promise<MarketplaceDocumentIssueResult> {
  v.admin(serviceActor)
  const deps = capture.dependencies(depsValue), runtime = capture.runtime(runtimeValue), id = v.uuid(idValue, 'id')
  return safely(async () => {
    const mapping = await db.transaction(tx => verifyMappedSource(tx, deps, id))
    const result = await issuePreparedInvoiceDocument(db, issuerScope(deps.policy, mapping.vendorId), runtime, mapping.id)
    return { document: await mappingView(db, mapping), error: result.error }
  })
}
/** Read-only original-provider recovery; neither this wrapper nor the generic reader submits a new document. */
export async function reconcileMarketplaceDocument<S extends MarketplaceDocumentsSchema>(db: TransactionalDatabase<S>, depsValue: MarketplaceDocumentDependencies<S>,
  serviceActor: Actor, runtimeValue: InvoiceDocumentRuntime, idValue: string): Promise<MarketplaceDocument> {
  v.admin(serviceActor)
  const deps = capture.dependencies(depsValue), runtime = capture.runtime(runtimeValue), id = v.uuid(idValue, 'id')
  return safely(async () => {
    const mapping = await db.transaction(tx => verifyMappedSource(tx, deps, id))
    await reconcilePreparedInvoiceDocument(db, issuerScope(deps.policy, mapping.vendorId), runtime, mapping.id)
    return mappingView(db, mapping)
  })
}
