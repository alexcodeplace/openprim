import { and, eq, inArray, sql } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import { lineRefundStates, order, orderLine, recordStep, type OrderActor } from '@openprim/commerce-orders'
import { createShipment, fulfillmentLineStepId, shipment } from '@openprim/commerce-fulfillment'
import { loadManual, manualView } from './access.js'
import { ManualShipmentError, manualResult } from './errors.js'
import { manualShipment, manualShipmentEvent, type ManualFulfillmentDbSchema } from './schema.js'
import { actorKey, snapshotActor, snapshotCreate } from './validate.js'
import type { CreateManualShipmentInput, ManualShipment } from './types.js'

/** Creates one immutable same-seller delivery allocation inside the paid-order transaction. */
export async function createManualShipment<S extends ManualFulfillmentDbSchema>(
  tx: PostgresTransaction<S>, actor: OrderActor, input: CreateManualShipmentInput,
): Promise<ManualShipment> {
  return manualResult(async () => {
    getTransactionIdentity(tx)
    const identity = snapshotActor(actor)
    if (!identity.isAdmin) throw new ManualShipmentError('SHIPMENT_FORBIDDEN')
    const request = snapshotCreate(input)
    const [purchase] = await tx.select().from(order).where(eq(order.id, request.orderId)).for('update')
    if (!purchase) throw new ManualShipmentError('SHIPMENT_NOT_FOUND')
    const [existing] = await tx.select({ id: manualShipment.shipmentId,
      same: sql<boolean>`${manualShipment.originalRequest} = ${JSON.stringify(request)}::jsonb` })
      .from(manualShipment).where(and(eq(manualShipment.orderId, request.orderId), eq(manualShipment.operationId, request.operationId)))
    if (existing) {
      if (!existing.same) throw new ManualShipmentError('SHIPMENT_CONFLICT')
      return manualView(await loadManual(tx, identity, existing.id, false))
    }
    if (!['paid', 'fulfilled', 'completed'].includes(purchase.status)
      || (purchase.total > 0n && !purchase.chargeRef)) throw new ManualShipmentError('SHIPMENT_NOT_PAID')
    const lines = await tx.select({ id: orderLine.id, kind: orderLine.kind, vendorId: orderLine.vendorId }).from(orderLine)
      .where(and(eq(orderLine.orderId, request.orderId), inArray(orderLine.id, [...request.lineIds])))
    const vendorId = lines[0]?.vendorId ?? null
    if (lines.length !== request.lineIds.length || lines.some(line => line.kind !== 'physical' || line.vendorId !== vendorId)) {
      throw new ManualShipmentError('SHIPMENT_INVALID_INPUT', 'lineIds')
    }
    const refunds = await lineRefundStates(tx, request.orderId)
    if (lines.some(line => ['full', 'pending'].includes(refunds.get(line.id) ?? 'none'))) throw new ManualShipmentError('SHIPMENT_NOT_PAID')
    // Savepoint keeps this operation atomic even if an outer caller catches a domain rejection.
    return tx.transaction(async operationTx => {
      for (const lineId of request.lineIds) {
        const won = await recordStep(operationTx, request.orderId, fulfillmentLineStepId(lineId), { kind: 'physical', lineId })
        if (!won) throw new ManualShipmentError('SHIPMENT_CONFLICT')
      }
      const created = await createShipment(operationTx, { orderId: request.orderId, lineIds: [...request.lineIds], address: request.address })
      const [updated] = await operationTx.update(shipment).set({ handling: request.method === 'pickup' ? 'pickup' : 'manual' })
        .where(and(eq(shipment.id, created.id), eq(shipment.orderId, request.orderId))).returning({ id: shipment.id })
      if (!updated) throw new ManualShipmentError('SHIPMENT_INTEGRITY')
      await operationTx.insert(manualShipment).values({ shipmentId: created.id, orderId: request.orderId,
        operationId: request.operationId, vendorId, pickupLocationId: request.pickupLocationId ?? null, originalRequest: request })
      await operationTx.insert(manualShipmentEvent).values({ shipmentId: created.id, operationId: 'created',
        actorKey: actorKey(identity), command: { kind: 'created' }, fromStatus: null, toStatus: 'pending' })
      return manualView(await loadManual(operationTx, identity, created.id, false))
    })
  })
}
