import { and, eq } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import type { StandardSchemaV1 } from '@standard-schema/spec'
import { orderStep, recordStep } from '@openprim/commerce-orders'
import { getOrderRefund } from '@openprim/commerce-orders/finance'
import { manualShipment, manualShipmentEvent } from '../manual.js'
import { insertOutboxRow, outboxTable } from '@openprim/jobs/outbox'
import { system } from '@openprim/util/actor'
import type { PurchaseDbSchema } from './schema.js'
import type { PurchaseChange, PurchaseChangedEvent, PurchaseComposition } from './types.js'
import { lockSession, snapshot, type PurchaseSnapshot } from './rows.js'
import { composition } from './config.js'
import { eventStepId } from './keys.js'
import { PurchaseError, integrity, safely } from './errors.js'
import * as v from './validate.js'

export const PURCHASE_CHANGED_EVENT = 'commerce.purchase.changed'
export const purchaseChangedEventSchema: StandardSchemaV1<unknown, PurchaseChangedEvent> = {
  '~standard': { version: 1, vendor: 'openprim', validate(value) {
    try {
      v.object(value, 'event')
      return { value: { purchaseId: v.uuid(value.purchaseId, 'purchaseId'), orderId: v.uuid(value.orderId, 'orderId'), event: v.change(value.event as PurchaseChange) } }
    } catch { return { issues: [{ message: 'Invalid purchase source event' }] } }
  } },
}
async function verifyEvent<S extends PurchaseDbSchema>(tx: PostgresTransaction<S>, source: PurchaseSnapshot, event: PurchaseChange): Promise<void> {
  const row = source.row
  if (row.state !== 'paid' || source.finance.status !== 'paid' || row.paidAt?.getTime() !== source.finance.paidAt?.getTime()) throw new PurchaseError('PURCHASE_INVALID_STATE')
  if (event.kind === 'refund') {
    const refund = await getOrderRefund(tx, system, event.refundId)
    if (!refund || refund.orderId !== row.orderId || refund.state !== 'executed') throw new PurchaseError('PURCHASE_NOT_FOUND')
  }
  if (event.kind === 'shipment') {
    if (!source.deliveries.some(item => item.shipmentId === event.shipmentId)) throw new PurchaseError('PURCHASE_NOT_FOUND')
    const [proof] = await tx.select({ id: manualShipmentEvent.id }).from(manualShipmentEvent)
      .innerJoin(manualShipment, eq(manualShipment.shipmentId, manualShipmentEvent.shipmentId)).where(and(
        eq(manualShipmentEvent.shipmentId, event.shipmentId), eq(manualShipmentEvent.operationId, event.operationId), eq(manualShipment.orderId, row.orderId!)))
    if (!proof) throw new PurchaseError('PURCHASE_NOT_FOUND')
  }
}
/** Existing order step and jobs outbox commit with the source effect; duplicate publication checks both records. */
export async function publishEvent<S extends PurchaseDbSchema>(tx: PostgresTransaction<S>, source: PurchaseSnapshot, event: PurchaseChange): Promise<string> {
  await verifyEvent(tx, source, event)
  const orderId = source.row.orderId!
  const stepId = await eventStepId(event)
  const payload: PurchaseChangedEvent = { purchaseId: source.row.id, orderId, event }
  const [existing] = await tx.select().from(orderStep).where(and(eq(orderStep.orderId, orderId), eq(orderStep.stepId, stepId)))
  if (existing) {
    v.object(existing.result, 'storedEvent')
    const outboxId = v.uuid(existing.result.outboxId, 'outboxId')
    const [message] = await tx.select().from(outboxTable).where(eq(outboxTable.id, outboxId))
    integrity(message !== undefined && message.aggregateType === 'purchase' && message.aggregateId === source.row.id && message.eventType === PURCHASE_CHANGED_EVENT)
    const decoded = await purchaseChangedEventSchema['~standard'].validate(message.payload)
    integrity(!decoded.issues && v.serialize(decoded.value) === v.serialize(payload))
    return outboxId
  }
  const outboxId = crypto.randomUUID()
  integrity(await recordStep(tx, orderId, stepId, { outboxId }))
  const written = await insertOutboxRow(tx, { id: outboxId, aggregateType: 'purchase', aggregateId: source.row.id, eventType: PURCHASE_CHANGED_EVENT, payload })
  integrity(written.id === outboxId && written.aggregateId === source.row.id && written.eventType === PURCHASE_CHANGED_EVENT)
  return outboxId
}
/** Service-only event publication verifies original source facts, never a caller's paid/refunded flag. */
export async function queuePurchaseReconciliation<S extends PurchaseDbSchema>(tx: PostgresTransaction<S>, depsValue: PurchaseComposition<S>, purchaseId: string, eventValue: PurchaseChange): Promise<string> {
  getTransactionIdentity(tx)
  const id = v.uuid(purchaseId, 'purchaseId'), event = v.change(eventValue), deps = composition(depsValue)
  return safely(() => tx.transaction(async scoped => {
    const { row } = await lockSession(scoped, deps, id)
    return publishEvent(scoped, await snapshot(scoped, row), event)
  }))
}
