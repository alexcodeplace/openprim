import { and, eq } from 'drizzle-orm'
import type { TransactionalDatabase } from '@openprim/db'
import { defineJobs } from '@openprim/jobs'
import { getPurchase, reconcilePurchasePrograms, PURCHASE_CHANGED_EVENT, purchaseChangedEventSchema,
  type PurchaseActor } from '@openprim/commerce-checkout/purchase'
import { getOrderRefund } from '@openprim/commerce-orders/finance'
import { getManualShipment, isManualShipmentError, manualShipmentEvent, type ManualShipment } from '@openprim/commerce-fulfillment/manual'
import { reconcileMarketplaceEarnings } from '@openprim/commerce-marketplace/settlement'
import { issueMarketplaceDocument, reconcileMarketplaceDocument, prepareMarketplaceSaleDocuments, prepareMarketplaceRefundDocuments,
  type MarketplaceDocumentsSchema, type MarketplaceDocumentDependencies, type MarketplaceDocumentBatch } from '@openprim/commerce-marketplace/documents'
import type { InvoiceDocumentRuntime } from '@openprim/invoicing/documents'

const codes = ['BLUEPRINT_CONFIG', 'BLUEPRINT_SOURCE', 'BLUEPRINT_DOCUMENT_UNRESOLVED'] as const
export type MarketplaceBlueprintErrorCode = typeof codes[number]
export class MarketplaceBlueprintError extends Error {
  override readonly name = 'MarketplaceBlueprintError'
  constructor(readonly code: MarketplaceBlueprintErrorCode) { super(code) }
}
export function isMarketplaceBlueprintError(error: unknown): error is MarketplaceBlueprintError {
  if (!error || typeof error !== 'object') return false
  const value = error as Record<string, unknown>
  return value.name === 'MarketplaceBlueprintError' && typeof value.code === 'string'
    && codes.includes(value.code as MarketplaceBlueprintErrorCode) && value.message === value.code
}
export interface MarketplaceEventContext<S extends MarketplaceDocumentsSchema> {
  db: TransactionalDatabase<S>
  documents: MarketplaceDocumentDependencies<S>
  serviceActor: PurchaseActor
  invoices: InvoiceDocumentRuntime
}

/** Handlers for `createJobs({ …, outbox: true })`. Domain claims, amounts and effects stay with their native owners. */
export function marketplacePurchaseJobs<S extends MarketplaceDocumentsSchema>(context: MarketplaceEventContext<S>) {
  if (!context || !context.db
    || typeof context.db.transaction !== 'function' || !context.documents?.purchase || !context.invoices?.provider
    || !context.serviceActor || context.serviceActor.isAdmin !== true || typeof context.serviceActor.userId !== 'string'
    || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(context.serviceActor.userId)) {
    throw new MarketplaceBlueprintError('BLUEPRINT_CONFIG')
  }
  const db = context.db, documents = context.documents, invoices = context.invoices
  const actor: PurchaseActor = { userId: context.serviceActor.userId.toLowerCase(), isAdmin: true }
  async function issue(batch: MarketplaceDocumentBatch): Promise<void> {
    for (const item of batch.items) {
      if (item.document.state === 'reconciliation_required') {
        const recovered = await reconcileMarketplaceDocument(db, documents, actor, invoices, item.id)
        if (recovered.document.state !== 'issued') throw new MarketplaceBlueprintError('BLUEPRINT_DOCUMENT_UNRESOLVED')
        continue
      }
      // The native issuer commits its claim before provider I/O. There is no enclosing transaction here.
      const result = await issueMarketplaceDocument(db, documents, actor, invoices, item.id)
      if (result.error !== null || result.document.document.state !== 'issued') {
        throw new MarketplaceBlueprintError('BLUEPRINT_DOCUMENT_UNRESOLVED')
      }
    }
  }
  return defineJobs({ [PURCHASE_CHANGED_EVENT]: { schema: purchaseChangedEventSchema, run: async (payload) => {
    const purchase = await getPurchase(db, actor, payload.purchaseId)
    if (!purchase || purchase.orderId !== payload.orderId || purchase.state !== 'paid') {
      throw new MarketplaceBlueprintError('BLUEPRINT_SOURCE')
    }
    // A schema-valid envelope is not authorization for a foreign or nonexistent source event.
    if (payload.event.kind === 'refund') {
      const refund = await getOrderRefund(db, actor, payload.event.refundId)
      if (!refund || refund.orderId !== purchase.orderId || refund.state !== 'executed') {
        throw new MarketplaceBlueprintError('BLUEPRINT_SOURCE')
      }
    }
    if (payload.event.kind === 'shipment') {
      let shipment: ManualShipment
      try { shipment = await getManualShipment(db, actor, payload.event.shipmentId) }
      catch (error) {
        if (isManualShipmentError(error) && error.code === 'SHIPMENT_NOT_FOUND') throw new MarketplaceBlueprintError('BLUEPRINT_SOURCE')
        throw error
      }
      const [event] = await db.select({ id: manualShipmentEvent.id }).from(manualShipmentEvent).where(and(
        eq(manualShipmentEvent.shipmentId, payload.event.shipmentId), eq(manualShipmentEvent.operationId, payload.event.operationId),
      )).limit(1)
      if (shipment.shipment.orderId !== purchase.orderId || !event) throw new MarketplaceBlueprintError('BLUEPRINT_SOURCE')
    }
    await db.transaction(tx => reconcilePurchasePrograms(tx, documents.purchase, purchase.id))
    await db.transaction(tx => reconcileMarketplaceEarnings(tx, documents.purchase, purchase.id))
    await issue(await db.transaction(tx => prepareMarketplaceSaleDocuments(tx, documents, purchase.id)))
    if (payload.event.kind === 'refund') {
      const refundId = payload.event.refundId
      await issue(await db.transaction(tx => prepareMarketplaceRefundDocuments(tx, documents, purchase.id, refundId)))
    }
    // The job is completed only after this entire handler succeeds. Until then it is tried again.
  } } })
}
