import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import { order } from '@openprim/commerce-orders'
import { eq } from 'drizzle-orm'
import { getManualShipment } from '@openprim/commerce-fulfillment/manual'
import type { PurchaseDbSchema } from './schema.js'
import type { PurchaseComposition, PurchaseSellerFacts, PurchaseSettlementFacts } from './types.js'
import { integrity, safely } from './errors.js'
import { lockSession, snapshot } from './rows.js'
import { confirmationReference } from './keys.js'
import * as v from './validate.js'

/** Reads only the frozen seller identities and verified outcome; never current fees or balance guesses. */
export async function readPurchaseSettlementSource<S extends PurchaseDbSchema>(tx: PostgresTransaction<S>, deps: PurchaseComposition<S>, purchaseId: string): Promise<PurchaseSettlementFacts> {
  getTransactionIdentity(tx)
  const id = v.uuid(purchaseId, 'purchaseId')
  return safely(() => tx.transaction(async scoped => {
    const { row } = await lockSession(scoped, deps, id)
    integrity(row.state !== 'preparing' && row.orderId !== null)
    const source = await snapshot(scoped, row)
    const [originalOrder] = await scoped.select({ chargeRef: order.chargeRef }).from(order).where(eq(order.id, row.orderId)).limit(1)
    integrity(originalOrder !== undefined)
    const sellers: PurchaseSellerFacts[] = []
    for (const vendorId of [...new Set(source.lines.map(line => line.vendorId))].sort()) {
      const lines = source.lines.filter(line => line.vendorId === vendorId), first = lines[0]!
      integrity(lines.every(line => line.vendorOwnerUserId === first.vendorOwnerUserId && line.settlementPolicyRef === first.settlementPolicyRef))
      const delivery = source.deliveries.find(item => item.vendorId === vendorId)
      integrity(delivery !== undefined)
      let confirmedAt: Date | null = null, confirmationRef: string | null = null
      if (delivery.shipmentId !== null) {
        const actual = await getManualShipment(scoped, { userId: row.buyerUserId, isAdmin: true }, delivery.shipmentId)
        integrity(actual.shipment.orderId === row.orderId && actual.vendorId === vendorId
          && v.serialize([...actual.shipment.lineIds].sort()) === v.serialize(lines.map(line => line.orderLineId).sort()))
        if (actual.confirmedAt !== null) {
          integrity(actual.shipment.status === 'confirmed' || actual.shipment.status === 'picked_up')
          confirmedAt = v.date(actual.confirmedAt, 'confirmedAt')
          confirmationRef = await confirmationReference([{ id: actual.shipment.id, confirmedAt }])
        }
      }
      const components = source.finance.items.filter(item => item.vendorId === vendorId).map(item => ({ itemId: item.id,
        amountMinor: item.vendorShareMinor, refundedMinor: item.refundedVendorMinor }))
      integrity(components.length > 0 && components.every(item => item.refundedMinor >= 0n && item.refundedMinor <= item.amountMinor))
      if (row.state === 'paid') integrity(delivery.shipmentId !== null)
      sellers.push({ vendorId, ownerUserId: first.vendorOwnerUserId, settlementPolicyRef: first.settlementPolicyRef,
        shipmentId: delivery.shipmentId, confirmedAt, confirmationRef, components })
    }
    return { purchaseId: row.id, orderId: row.orderId, buyerUserId: row.buyerUserId, currency: row.currency, state: row.state,
      paidAt: source.finance.paidAt === null ? null : new Date(source.finance.paidAt),
      paymentRef: source.finance.status === 'paid' ? originalOrder.chargeRef : null, sellers }
  }))
}
