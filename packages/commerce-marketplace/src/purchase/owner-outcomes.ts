import { and, eq } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import { getOrderRefund, recordOrderRefundOutcome, type OrderFinanceRefund, type OrderRefundEvidence } from '@openprim/commerce-orders/finance'
import { advanceManualShipment, getManualShipment, isManualShipmentError, type ManualShipment, type ShipmentRequester } from '../manual.js'
import { system } from '@openprim/util/actor'
import { purchaseSession, type PurchaseDbSchema } from './schema.js'
import type { AdvancePurchaseShipmentInput, PurchaseComposition } from './types.js'
import { lockSession, snapshot } from './rows.js'
import { lockOriginalReservations } from './sources.js'
import { publishEvent } from './events.js'
import { composition } from './config.js'
import { PurchaseError, safely } from './errors.js'
import * as v from './validate.js'

/** Customer/source locks precede finance locks, and the original successful refund publishes atomically. */
export async function recordPurchaseRefundOutcome<S extends PurchaseDbSchema>(tx: PostgresTransaction<S>, depsValue: PurchaseComposition<S>, purchaseId: string,
  refundIdValue: string, evidenceValue: OrderRefundEvidence): Promise<OrderFinanceRefund> {
  getTransactionIdentity(tx)
  const id = v.uuid(purchaseId, 'purchaseId'), refundId = v.uuid(refundIdValue, 'refundId')
  const evidence = v.refundEvidence(evidenceValue), deps = composition(depsValue)
  return safely(() => tx.transaction(async scoped => {
    const { row } = await lockSession(scoped, deps, id)
    const source = await snapshot(scoped, row)
    if (row.state !== 'paid') throw new PurchaseError('PURCHASE_INVALID_STATE')
    const original = await getOrderRefund(scoped, system, refundId)
    if (!original || original.orderId !== row.orderId) throw new PurchaseError('PURCHASE_NOT_FOUND')
    await lockOriginalReservations(scoped, source)
    const result = await recordOrderRefundOutcome(scoped, refundId, evidence)
    if (result.state === 'executed') await publishEvent(scoped, await snapshot(scoped, row), { kind: 'refund', refundId })
    return result
  }))
}
/** Fulfillment still owns all role, state and pickup-proof checks; this wrapper only coordinates the source event. */
export async function advancePurchaseShipment<S extends PurchaseDbSchema>(tx: PostgresTransaction<S>, depsValue: PurchaseComposition<S>, actorValue: ShipmentRequester,
  inputValue: AdvancePurchaseShipmentInput): Promise<ManualShipment> {
  getTransactionIdentity(tx)
  v.object(inputValue, 'input')
  const actor = v.shipmentActor(actorValue), deps = composition(depsValue)
  const id = v.uuid(inputValue.purchaseId, 'purchaseId'), shipmentId = v.uuid(inputValue.shipmentId, 'shipmentId')
  const operationId = v.id(inputValue.operationId, 'operationId'), command = v.shipmentCommand(inputValue.command)
  return safely(() => tx.transaction(async scoped => {
    let visible: ManualShipment
    try { visible = await getManualShipment(scoped, actor, shipmentId) }
    catch (error) {
      if (isManualShipmentError(error) && error.code === 'SHIPMENT_NOT_FOUND') throw new PurchaseError('PURCHASE_NOT_FOUND')
      throw error
    }
    const [association] = await scoped.select({ id: purchaseSession.id }).from(purchaseSession)
      .where(and(eq(purchaseSession.id, id), eq(purchaseSession.orderId, visible.shipment.orderId))).limit(1)
    if (!association) throw new PurchaseError('PURCHASE_NOT_FOUND')
    const { row } = await lockSession(scoped, deps, id)
    const source = await snapshot(scoped, row)
    if (!source.deliveries.some(item => item.shipmentId === shipmentId)) throw new PurchaseError('PURCHASE_NOT_FOUND')
    if (row.state !== 'paid') throw new PurchaseError('PURCHASE_INVALID_STATE')
    const result = await advanceManualShipment(scoped, actor, { shipmentId, operationId, command })
    await publishEvent(scoped, source, { kind: 'shipment', shipmentId, operationId })
    return result
  }))
}
