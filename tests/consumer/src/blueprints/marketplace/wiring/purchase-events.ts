import type { TransactionalDatabase } from '@openprim/db'
import { defineJobs } from '@openprim/jobs'
import { PURCHASE_CHANGED_EVENT, purchaseChangedEventSchema, reconcilePurchasePrograms } from '@openprim/commerce-marketplace/purchase'
import { reconcileMarketplaceEarnings } from '@openprim/commerce-marketplace/settlement'
import { issueMarketplaceDocument, prepareMarketplaceRefundDocuments, prepareMarketplaceSaleDocuments, reconcileMarketplaceDocument,
  type MarketplaceDocumentBatch, type MarketplaceDocumentDependencies, type MarketplaceDocumentsSchema } from '@openprim/commerce-marketplace/documents'
import type { InvoiceDocumentRuntime } from '@openprim/invoicing/documents'
import { system } from '@openprim/util/actor'

/**
 * What a paid, shipped or refunded purchase sets off: rewards for the partners, earnings for the sellers, and an invoice from each seller.
 * Pass it to `createJobs({ db, outbox: true, handlers })`. When a step fails, the job runs again later, and what is done already stays as
 * it is.
 */
export function marketplacePurchaseJobs<S extends MarketplaceDocumentsSchema>({ db, documents, invoices }: {
  db: TransactionalDatabase<S>
  documents: MarketplaceDocumentDependencies<S>
  invoices: InvoiceDocumentRuntime
}) {
  // Outside of a transaction, because the invoice service gets a request here.
  async function issue({ items }: MarketplaceDocumentBatch): Promise<void> {
    for (const { id, document } of items) {
      // Without an answer to the first request, there may be an invoice already. So look for it, and don't make a second one.
      const { document: { state } } = document.state === 'reconciliation_required'
        ? await reconcileMarketplaceDocument(db, documents, system, invoices, id)
        : (await issueMarketplaceDocument(db, documents, system, invoices, id)).document
      if (state !== 'issued') throw new Error(`The invoice ${id} is not issued yet`)
    }
  }

  return defineJobs({
    [PURCHASE_CHANGED_EVENT]: {
      schema: purchaseChangedEventSchema,
      run: async ({ purchaseId, event }) => {
        await db.transaction(tx => reconcilePurchasePrograms(tx, documents.purchase, purchaseId))
        await db.transaction(tx => reconcileMarketplaceEarnings(tx, documents.purchase, purchaseId))
        await issue(await db.transaction(tx => prepareMarketplaceSaleDocuments(tx, documents, purchaseId)))
        if (event.kind === 'refund') {
          await issue(await db.transaction(tx => prepareMarketplaceRefundDocuments(tx, documents, purchaseId, event.refundId)))
        }
      },
    },
  })
}
