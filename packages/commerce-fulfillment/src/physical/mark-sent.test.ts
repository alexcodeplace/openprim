import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { claimForCharge, createOrder, markPaid, order, recordStep, type OrderActor, type OrdersSchema, type ProductKind } from '@openprim/commerce-orders'
import { executeRefund, type RefundPort } from '@openprim/commerce-orders/returns'
import type { TransactionalDatabase } from '@openprim/db'
import type pg from 'pg'
import { system } from '@openprim/util/actor'
import { fulfillOrder } from '../fulfill.js'
import { startPg } from '../pg-harness.js'
import { shipment, type FulfillmentDbSchema } from '../schema.js'
import { createMemoryCarrierAdapter, createMemoryFulfillmentPorts } from '../testing.js'
import { buyShippingLabel } from './label.js'
import { markSent, type MarkSentInput } from './mark-sent.js'
import { createShipment } from './shipment.js'
import { trackShipment } from './track.js'

const ADMIN: OrderActor = system
const seller = (vendorId: string): OrderActor => ({ userId: 'seller-1', capabilities: [], vendorId })
const port: RefundPort = async (req) => ({
  kind: 'refunded', refundKey: req.refundKey, chargeKey: req.chargeKey, providerRef: 're_1', amount: req.amount, currency: 'EUR',
})
const code = (code: string) => ({ name: 'ManualShipmentError', code })

let db: TransactionalDatabase<FulfillmentDbSchema>
let pool: pg.Pool
let stop: (() => Promise<void>) | undefined
beforeAll(async () => {
  ;({ db, pool, stop } = await startPg())
}, 120_000)
afterAll(async () => { await stop?.() }, 30_000)

type Line = { kind?: ProductKind; vendorId?: string }
/** An order the way a checkout leaves it: paid, and with one parcel per physical line. */
async function setup(lines: Line[] = [{}, {}], options: { pay?: boolean; deliver?: boolean } = {}) {
  const total = 1000n * BigInt(lines.length)
  const created = await db.transaction((tx) => createOrder(tx, {
    idempotencyKey: crypto.randomUUID(), buyerRef: { guestEmail: 'buyer@example.com' }, currency: 'EUR', priceMode: 'exclusive',
    subtotal: total, tax: 0n, discount: 0n, total, splits: [{ vendorId: null, amount: total, funder: 'platform' }],
    lines: lines.map(({ kind = 'physical', vendorId }) => ({
      variantId: crypto.randomUUID(), kind, qty: 1, unitPrice: 1000n, lineTotal: 1000n, currency: 'EUR', vendorId: vendorId ?? null,
    })),
  }))
  if (options.pay !== false) {
    await db.transaction((tx) => claimForCharge(tx, created.id))
    await db.transaction((tx) => markPaid(tx, created.id, `pi_${created.id}`))
  }
  if (options.deliver !== false) await fulfillOrder(createMemoryFulfillmentPorts({ db }), created)
  const ids = created.lines.map((line) => line.id)
  const send = (input: Partial<MarkSentInput> = {}, actor = ADMIN) => db.transaction((tx) => markSent(tx, actor, { orderId: created.id, ...input }))
  const status = async () => (await db.select().from(order).where(eq(order.id, created.id)))[0]?.status
  const parcel = async (index: number) => (await db.select().from(shipment).where(eq(shipment.orderId, created.id)))
    .find((item) => item.lineIds.includes(ids[index]!))
  const refund = (index: number, amount = 1000n, through = port) =>
    executeRefund(db as unknown as TransactionalDatabase<OrdersSchema>, ADMIN, created.id, [{ orderLineId: ids[index]!, qty: 1, amount }], through)
  /** The query from the README: the lines that have not left. */
  const notLeft = async () => (await pool.query<{ line_id: string }>(`
    SELECT line.id AS line_id FROM order_line line
    WHERE line.order_id = $1 AND line.kind = 'physical' AND NOT EXISTS (
      SELECT 1 FROM shipment parcel
      WHERE parcel.order_id = line.order_id AND parcel.line_ids @> to_jsonb(line.id::text)
        AND parcel.status IN ('in_transit', 'delivered', 'failed', 'picked_up', 'confirmed'))`, [created.id])).rows.map((row) => row.line_id).sort()
  return { created, ids, send, status, parcel, refund, notLeft }
}

describe('markSent (real Postgres)', () => {
  it('sends the parcels one by one, and the order is fulfilled with the last one', async () => {
    const { ids, send, status, parcel, notLeft } = await setup()
    expect(await notLeft()).toEqual([...ids].sort())
    const first = await send({ lineIds: [ids[0]!], trackingNumber: '00340434161094000001', carrierName: 'DHL' })
    expect(first).toMatchObject({ everythingSent: false,
      sent: [{ lineIds: [ids[0]], status: 'in_transit', trackingNumber: '00340434161094000001', carrierKind: 'DHL' }] })
    expect(first.sent[0]?.sentAt).toBeInstanceOf(Date)
    expect(first.shipments).toEqual(first.sent)
    expect(await status()).toBe('paid')
    expect(await parcel(1)).toMatchObject({ status: 'pending', sentAt: null })
    expect(await notLeft()).toEqual([ids[1]])

    expect(await send({ lineIds: [ids[1]!] })).toMatchObject({ sent: [{ lineIds: [ids[1]] }], everythingSent: true })
    expect(await status()).toBe('fulfilled')
    expect(await notLeft()).toEqual([])
  })

  it('sends the rest without naming the lines, and says which parcels left with this call', async () => {
    const { ids, send, parcel } = await setup()
    await send({ lineIds: [ids[0]!], trackingNumber: 'A' })
    const before = await parcel(0)
    const { sent, shipments, everythingSent } = await send({ trackingNumber: 'B' })
    // The number of the first parcel must not be mailed again.
    expect(sent.map((item) => [item.lineIds, item.trackingNumber])).toEqual([[[ids[1]], 'B']])
    expect(shipments.map((item) => item.trackingNumber).sort()).toEqual(['A', 'B'])
    expect(everythingSent).toBe(true)
    expect(await parcel(0)).toEqual(before)
    expect((await parcel(1))?.trackingNumber).toBe('B')
  })

  it('returns the same on a second click, also at the same moment', async () => {
    const { ids, send, parcel } = await setup()
    const input = { lineIds: ids, trackingNumber: 'A' }
    const answers = await Promise.all([send(input), send(input)])
    expect(answers.map((answer) => answer.sent.length).sort()).toEqual([0, 2])
    expect(answers[0]!.shipments).toEqual(answers[1]!.shipments)
    const sentAt = (await parcel(0))?.sentAt
    expect(await send(input)).toMatchObject({ sent: [], everythingSent: true })
    expect((await parcel(0))?.sentAt).toEqual(sentAt)
  })

  it('refuses another tracking number for a parcel that is on its way', async () => {
    const { ids, send } = await setup()
    await send({ lineIds: [ids[0]!], trackingNumber: 'A', carrierName: 'DHL' })
    await expect(send({ lineIds: [ids[0]!], trackingNumber: 'B' })).rejects.toMatchObject(code('SHIPMENT_CONFLICT'))
    await expect(send({ lineIds: ids, trackingNumber: 'B' })).rejects.toMatchObject(code('SHIPMENT_CONFLICT'))
    await expect(send({ lineIds: [ids[0]!], carrierName: 'UPS' })).rejects.toMatchObject(code('SHIPMENT_CONFLICT'))
  })

  it('does not send what was refunded, and does not wait for it', async () => {
    const { ids, send, refund, status, parcel, notLeft } = await setup([{}, {}, {}])
    await refund(0)
    await expect(send({ lineIds: ids })).rejects.toMatchObject(code('SHIPMENT_NOT_PAID'))
    expect(await parcel(1)).toMatchObject({ status: 'pending' })

    const { sent, shipments, everythingSent } = await send()
    expect(sent.map((item) => item.lineIds[0]).sort()).toEqual([ids[1], ids[2]].sort())
    expect(shipments).toHaveLength(2)
    expect(everythingSent).toBe(true)
    // The shop would lose sight of the refund otherwise.
    expect(await status()).toBe('partially_refunded')
    expect(await parcel(0)).toMatchObject({ status: 'pending', sentAt: null })
    // It never left. `lineRefundStates` says that it is not owed any more.
    expect(await notLeft()).toEqual([ids[0]])
  })

  it('does not call an order fulfilled when all of it is being refunded and nothing left', async () => {
    const { send, refund, status, parcel } = await setup([{}])
    await refund(0, 1000n, async () => ({ kind: 'pending' }))
    expect(await send()).toEqual({ sent: [], shipments: [], everythingSent: false })
    expect(await status()).toBe('paid')
    expect(await parcel(0)).toMatchObject({ status: 'pending', sentAt: null })
  })

  it('waits for a refund that is under way, because the item is owed again when the provider refuses it', async () => {
    const pending: RefundPort = async () => ({ kind: 'pending' })
    const refused: RefundPort = async () => { throw Object.assign(new Error('refused'), { code: 'REFUND_FAILED' }) }
    const start = async () => {
      const order = await setup()
      await order.refund(0, 1000n, pending)
      expect(await order.send()).toMatchObject({ sent: [{ lineIds: [order.ids[1]] }], everythingSent: false })
      expect(await order.status()).toBe('paid')
      return order
    }

    const goesThrough = await start()
    await goesThrough.refund(0)
    expect(await goesThrough.status()).toBe('partially_refunded')
    expect(await goesThrough.send()).toMatchObject({ sent: [], everythingSent: true })
    expect(await goesThrough.status()).toBe('partially_refunded')

    const isRefused = await start()
    await expect(isRefused.refund(0, 1000n, refused)).rejects.toMatchObject({ code: 'REFUND_FAILED' })
    expect(await isRefused.status()).toBe('paid')
    expect(await isRefused.send()).toMatchObject({ sent: [{ lineIds: [isRefused.ids[0]] }], everythingSent: true })
    expect(await isRefused.status()).toBe('fulfilled')
  })

  it('sends a line of which a part was refunded', async () => {
    const { ids, send, refund, status } = await setup([{}])
    await refund(0, 300n)
    expect(await send({ lineIds: ids })).toMatchObject({ sent: [{ lineIds: ids }], everythingSent: true })
    expect(await status()).toBe('partially_refunded')
  })

  it('lets a vendor send their own lines only', async () => {
    const [vendorId, other] = [crypto.randomUUID(), crypto.randomUUID()]
    const { ids, send, status, parcel } = await setup([{ vendorId }, { vendorId: other }])
    await expect(send({ lineIds: [ids[1]!] }, seller(vendorId))).rejects.toMatchObject(code('SHIPMENT_NOT_FOUND'))
    for (const actor of [seller(crypto.randomUUID()), seller(''), { userId: crypto.randomUUID(), capabilities: ['orders.read'] },
      { userId: crypto.randomUUID(), capabilities: 'orders.manage' as unknown as string[] }, { userId: crypto.randomUUID() } as OrderActor]) {
      await expect(send({}, actor)).rejects.toMatchObject(code('SHIPMENT_NOT_FOUND'))
    }
    expect(await send({}, seller(vendorId))).toMatchObject({ sent: [{ lineIds: [ids[0]] }], shipments: [{ lineIds: [ids[0]] }], everythingSent: false })
    expect(await parcel(1)).toMatchObject({ status: 'pending' })
    expect(await status()).toBe('paid')
    await send({}, { userId: 'staff-1', capabilities: new Set(['orders.manage']) })
    expect(await status()).toBe('fulfilled')
  })

  it('refuses an order that is not paid, and lines or orders it does not know', async () => {
    const { created, ids, send, status, parcel } = await setup([{}], { pay: false })
    await expect(send()).rejects.toMatchObject(code('SHIPMENT_NOT_PAID'))
    expect(await status()).toBe('pending')
    expect(await parcel(0)).toMatchObject({ status: 'pending', sentAt: null })
    await expect(send({ lineIds: [crypto.randomUUID()] })).rejects.toMatchObject(code('SHIPMENT_NOT_FOUND'))
    await expect(send({ orderId: crypto.randomUUID() })).rejects.toMatchObject(code('SHIPMENT_NOT_FOUND'))
    for (const input of [{ orderId: 'x' }, { lineIds: [] }, { lineIds: ['x'] }, { lineIds: [ids[0]!, ids[0]!] }, { trackingNumber: ' ' }, { carrierName: 'a\nb' }]) {
      await expect(send({ orderId: created.id, ...input })).rejects.toMatchObject(code('SHIPMENT_INVALID_INPUT'))
    }
  })

  it('waits for parcels and downloads that are not there yet', async () => {
    const none = await setup([{}], { deliver: false })
    await expect(none.send()).rejects.toMatchObject(code('SHIPMENT_NOT_FOUND'))

    const { created, ids, send, status } = await setup([{}, { kind: 'digital' }], { deliver: false })
    await db.transaction((tx) => createShipment(tx, { orderId: created.id, lineIds: [ids[0]!], address: { line1: '1 Main St', city: 'Town', postalCode: '1', country: 'US' } }))
    expect(await send()).toMatchObject({ sent: [{ lineIds: [ids[0]] }], everythingSent: false })
    expect(await status()).toBe('paid')
    await db.transaction((tx) => recordStep(tx, created.id, `fulfill:${ids[1]}`, { kind: 'digital' }))
    expect(await send()).toMatchObject({ sent: [], everythingSent: true })
    expect(await status()).toBe('fulfilled')
  })

  it('sends a parcel with several lines as a whole', async () => {
    const { created, ids, send } = await setup([{}, {}], { deliver: false })
    await db.transaction((tx) => createShipment(tx, { orderId: created.id, lineIds: ids, address: { line1: '1 Main St', city: 'Town', postalCode: '1', country: 'US' } }))
    await expect(send({ lineIds: [ids[0]!] })).rejects.toMatchObject(code('SHIPMENT_INVALID_INPUT'))
    expect(await send({ lineIds: ids })).toMatchObject({ sent: [{ lineIds: ids }], everythingSent: true })
  })

  it('sends a parcel in which one of the lines was refunded, for the sake of the other one', async () => {
    const { created, ids, send, refund, status } = await setup([{}, {}], { deliver: false })
    await db.transaction((tx) => createShipment(tx, { orderId: created.id, lineIds: ids, address: { line1: '1 Main St', city: 'Town', postalCode: '1', country: 'US' } }))
    await refund(0)
    expect(await send({ lineIds: ids })).toMatchObject({ sent: [{ lineIds: ids }], everythingSent: true })
    expect(await status()).toBe('partially_refunded')
  })

  it('does not call an order complete when a parcel for manual delivery was cancelled', async () => {
    const { ids, send, status, parcel, notLeft } = await setup()
    await db.update(shipment).set({ handling: 'manual', status: 'cancelled' }).where(eq(shipment.id, (await parcel(0))!.id))
    expect(await send()).toMatchObject({ sent: [{ lineIds: [ids[1]] }], everythingSent: false })
    expect(await status()).toBe('paid')
    expect(await notLeft()).toEqual([ids[0]])
  })

  it('leaves parcels alone that go through the calls for manual delivery', async () => {
    const { ids, send, parcel } = await setup([{}])
    await db.update(shipment).set({ handling: 'manual' }).where(eq(shipment.id, (await parcel(0))!.id))
    await expect(send({ lineIds: ids })).rejects.toMatchObject(code('SHIPMENT_CONFLICT'))
    await expect(send()).rejects.toMatchObject(code('SHIPMENT_NOT_FOUND'))
  })

  it('keeps the number of a label, and records when a carrier reports the parcel first', async () => {
    const { send, status, parcel } = await setup()
    const carrier = createMemoryCarrierAdapter()
    for (const index of [0, 1]) await buyShippingLabel(db, (await parcel(index))!.id, carrier)
    expect((await parcel(0))?.sentAt).toBeNull()
    await trackShipment(db, (await parcel(0))!.id, carrier)
    const reported = (await parcel(0))?.sentAt
    expect(reported).toBeInstanceOf(Date)

    expect(await send()).toMatchObject({ sent: [{ id: (await parcel(1))!.id }], everythingSent: true })
    expect((await parcel(0))?.sentAt).toEqual(reported)
    expect(await parcel(1)).toMatchObject({ status: 'in_transit', trackingNumber: 'TRACK-MEMORY-001', carrierKind: 'memory' })
    expect(await status()).toBe('fulfilled')
  })

  it('does not take the day of delivery for the day a parcel left', async () => {
    const { parcel } = await setup([{}])
    // On its way since before `sent_at` was there.
    await db.update(shipment).set({ status: 'in_transit', trackingNumber: 'A' }).where(eq(shipment.id, (await parcel(0))!.id))
    const carrier = createMemoryCarrierAdapter({ track: async (trackingNumber) => ({ trackingNumber, status: 'delivered' }) })
    await trackShipment(db, (await parcel(0))!.id, carrier)
    expect(await parcel(0)).toMatchObject({ status: 'delivered', sentAt: null })
  })

  it('counts a parcel as sent when the first report of the carrier is a failed delivery, in the result and in the table', async () => {
    const { ids, send, parcel, notLeft } = await setup()
    const carrier = createMemoryCarrierAdapter({ track: async (trackingNumber) => ({ trackingNumber, status: 'failed' }) })
    await buyShippingLabel(db, (await parcel(0))!.id, carrier)
    await trackShipment(db, (await parcel(0))!.id, carrier)
    expect(await parcel(0)).toMatchObject({ status: 'failed', sentAt: expect.any(Date) })
    expect(await notLeft()).toEqual([ids[1]])
    expect(await send()).toMatchObject({ sent: [{ id: (await parcel(1))!.id }], everythingSent: true })
    expect(await notLeft()).toEqual([])
  })
})
