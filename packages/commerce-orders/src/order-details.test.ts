import { eq, sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createPgliteClient } from '@openprim/db/pglite'
import { system } from '@openprim/util/actor'
import { claimForCharge } from './claim-for-charge.js'
import { createOrder } from './create-order.js'
import { isOrderIdempotencyConflictError } from './errors.js'
import { getOrderById } from './get-order-by-id.js'
import { listOrders } from './list-orders.js'
import { markPaid } from './mark-paid.js'
import { pushSchema } from './migrate.js'
import { order, orderLine, ordersSchema } from './schema.js'
import type { NewOrder, NewOrderLine } from './types.js'

const BUYER = '33333333-3333-4333-8333-333333333333'
const [MUGS, LAPTOP] = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222']

async function freshDb() {
  const db = createPgliteClient({ schema: ordersSchema })
  await pushSchema(db)
  return db
}
type Db = Awaited<ReturnType<typeof freshDb>>
const save = (db: Db, input: NewOrder) => db.transaction((tx) => createOrder(tx, input))

const mugs: NewOrderLine = {
  variantId: MUGS, kind: 'physical', qty: 2, unitPrice: 1261n, lineTotal: 2521n, currency: 'EUR', vendorId: 'vendor-a',
  title: 'Mug, blue', paidMinor: 3000n, taxMinor: 479n, taxEvidence: { country: 'DE', percent: '19' },
}
const laptop: NewOrderLine = {
  variantId: LAPTOP, kind: 'physical', qty: 1, unitPrice: 84034n, lineTotal: 84034n, currency: 'EUR', vendorId: 'vendor-b',
  title: 'Laptop', paidMinor: 90000n, taxMinor: 14370n, taxEvidence: { country: 'DE', percent: '19' },
}
/** Two mugs for 30.00, a laptop for 1,000.00 with a coupon of 100.00, and shipping for 5.00. All prices with 19% tax. */
function newOrder(over: Partial<NewOrder> = {}): NewOrder {
  return {
    idempotencyKey: crypto.randomUUID(), buyerRef: { userId: BUYER }, currency: 'EUR', priceMode: 'inclusive',
    subtotal: 86555n, shipping: 420n, tax: 14929n, discount: 8404n, total: 93500n,
    shippingTaxMinor: 80n, shippingTaxEvidence: { country: 'DE', percent: '19' }, taxRef: 'taxcalc_1',
    lines: [mugs, laptop], splits: [{ vendorId: null, amount: 93500n, funder: 'platform' }], ...over,
  }
}
const without = (line: NewOrderLine, ...fields: (keyof NewOrderLine)[]) =>
  Object.fromEntries(Object.entries(line).filter(([field]) => !fields.includes(field as keyof NewOrderLine))) as unknown as NewOrderLine
const plain = (line: NewOrderLine) => ({ ...without(line, 'title', 'paidMinor', 'taxMinor', 'taxEvidence'), lineTotal: line.unitPrice * BigInt(line.qty) })
/** The same purchase the way it was saved before lines had amounts. */
function plainOrder(over: Partial<NewOrder> = {}): NewOrder {
  const { shippingTaxMinor: _tax, shippingTaxEvidence: _evidence, taxRef: _ref, ...rest } = newOrder()
  return { ...rest, subtotal: 86556n, discount: 8405n, lines: [mugs, laptop].map(plain), ...over }
}

describe('what an order keeps', () => {
  it('returns names, amounts and dates the same way from every call', async () => {
    const db = await freshDb()
    const before = Date.now()
    const created = await save(db, newOrder())

    expect(created.createdAt.getTime()).toBeGreaterThanOrEqual(before)
    expect(created.paidAt).toBeNull()
    const line = (variantId: string) => created.lines.find((item) => item.variantId === variantId)
    expect(line(MUGS)).toMatchObject({ title: 'Mug, blue', paidMinor: 3000n, taxMinor: 479n, lineTotal: 2521n })
    expect(line(LAPTOP)).toMatchObject({ title: 'Laptop', paidMinor: 90000n, taxMinor: 14370n })
    for (const [actor, order] of [[system, created], [{ userId: BUYER, capabilities: [] }, { ...created, splits: [] }]] as const) {
      expect(await getOrderById(db, actor, created.id)).toEqual(order)
      expect((await listOrders(db, actor)).items).toEqual([order])
    }
  })

  it('keeps how the tax was worked out, for the server only', async () => {
    const db = await freshDb()
    const created = await save(db, newOrder())
    const [row] = await db.select().from(order).where(eq(order.id, created.id))
    expect(row).toMatchObject({ shippingTaxMinor: 80n, shippingTaxEvidence: { country: 'DE', percent: '19' }, taxRef: 'taxcalc_1' })
    const lines = await db.select().from(orderLine).where(eq(orderLine.orderId, created.id))
    expect(lines.map((line) => line.taxEvidence)).toEqual([mugs.taxEvidence, laptop.taxEvidence])
    const wire = JSON.stringify(created, (_, value: unknown) => typeof value === 'bigint' ? String(value) : value)
    for (const word of ['percent', 'taxcalc_1', 'Evidence', 'taxRef']) expect(wire).not.toContain(word)
  })

  it('records when an order was paid, once', async () => {
    const db = await freshDb()
    const { id } = await save(db, newOrder())
    await db.transaction((tx) => claimForCharge(tx, id))
    const before = Date.now()
    await db.transaction((tx) => markPaid(tx, id, 'pi_1'))
    const paidAt = (await getOrderById(db, system, id))?.paidAt
    expect(paidAt?.getTime()).toBeGreaterThanOrEqual(before)
    expect(await db.transaction((tx) => markPaid(tx, id, 'pi_1'))).toBe(false)
    expect((await getOrderById(db, system, id))?.paidAt).toEqual(paidAt)
  })

  it('works without any of it, as before', async () => {
    const db = await freshDb()
    const created = await save(db, plainOrder())
    for (const line of created.lines) expect(line).toMatchObject({ title: null, paidMinor: null, taxMinor: null })
    expect(await getOrderById(db, system, created.id)).toEqual(created)
  })

  it('shows a vendor the exact amounts of their lines', async () => {
    const db = await freshDb()
    const { id } = await save(db, newOrder())
    // The coupon was for the laptop. By value, the mugs would carry a part of it.
    expect(await getOrderById(db, { userId: 'seller-1', capabilities: [], vendorId: 'vendor-a' }, id)).toMatchObject({ subtotal: 2521n, tax: 479n, discount: 0n, shipping: 0n, total: 3000n })
    expect(await getOrderById(db, { userId: 'seller-1', capabilities: [], vendorId: 'vendor-b' }, id)).toMatchObject({ subtotal: 84034n, tax: 14370n, discount: 8404n, total: 90000n })
  })
})

describe('amounts that do not add up', () => {
  const [paid, tax] = [{ code: 'ORDER_INTEGRITY', detail: 'paid' }, { code: 'ORDER_INTEGRITY', detail: 'tax' }]
  const invalid = (field: string) => ({ code: 'ORDER_VALIDATION', field })
  it.each([
    ['lines that miss a cent of the total', { lines: [{ ...mugs, paidMinor: 2999n }, laptop] }, paid],
    ['taxed shipping without its tax', { shippingTaxMinor: undefined, shippingTaxEvidence: undefined }, tax],
    ['the tax of the lines', { lines: [{ ...mugs, taxMinor: 478n }, laptop] }, tax],
    ['a line that costs more than its price and tax, made up on another', { lines: [{ ...mugs, paidMinor: 4500n }, { ...laptop, paidMinor: 88500n }] }, paid],
    ['more tax on shipping than on the order', { lines: [mugs, laptop].map(plain), subtotal: 86556n, discount: 8405n, shippingTaxMinor: 14930n }, tax],
    ['amounts on some lines only', { lines: [mugs, without(laptop, 'paidMinor')] }, invalid('paidMinor')],
    ['tax on some lines only', { lines: [mugs, without(laptop, 'taxMinor', 'taxEvidence')] }, invalid('taxMinor')],
    ['a negative amount', { lines: [{ ...mugs, paidMinor: -1n }, laptop] }, invalid('paidMinor')],
    ['evidence without a tax', { lines: [mugs, laptop].map((line) => without(line, 'taxMinor')) }, invalid('taxEvidence')],
    ['evidence that JSON cannot hold', { lines: [{ ...mugs, taxEvidence: { tax: 1n } }, laptop] }, invalid('taxEvidence')],
    ['an empty name', { lines: [{ ...mugs, title: '  ' }, laptop] }, invalid('title')],
    ['a line total that is a whole piece off', { lines: [{ ...mugs, unitPrice: 1259n }, laptop] }, { code: 'ORDER_INTEGRITY', detail: 'lines' }],
  ] as [string, Partial<NewOrder>, object][])('refuses %s', async (_, over, error) => {
    const db = await freshDb()
    await expect(save(db, newOrder(over))).rejects.toMatchObject(error)
    expect(await db.select().from(order)).toHaveLength(0)
  })

  it('accepts a net total that the pieces do not divide only from a line that brings its tax', async () => {
    const db = await freshDb()
    // 1261 twice is 2522, and the tax of both mugs together leaves 2521.
    await save(db, newOrder())
    await expect(save(db, plainOrder({ subtotal: 86555n, discount: 8404n, lines: [{ ...plain(mugs), lineTotal: 2521n }, plain(laptop)] })))
      .rejects.toMatchObject({ code: 'ORDER_INTEGRITY', detail: 'lines' })
  })

  it('takes a name with spaces around it', async () => {
    const db = await freshDb()
    const { lines } = await save(db, newOrder({ lines: [{ ...mugs, title: ' Mug ' }, laptop] }))
    expect(lines.map((line) => line.title)).toContain('Mug')
  })
})

describe('trying again with the same key', () => {
  it('returns the first order when the product was renamed or the tax worked out again', async () => {
    const db = await freshDb()
    const input = newOrder()
    const first = await save(db, input)
    const again = await save(db, { ...input, taxRef: 'taxcalc_2', shippingTaxEvidence: { at: 'later' },
      lines: [{ ...mugs, title: 'Mug, navy', taxEvidence: { at: 'later' } }, laptop] })
    expect(again).toEqual(first)
  })

  it('refuses other amounts for a line', async () => {
    const db = await freshDb()
    const input = newOrder()
    await save(db, input)
    // The same totals, with the coupon on both lines.
    const moved = [{ ...mugs, paidMinor: 2900n }, { ...laptop, paidMinor: 90100n }]
    await expect(save(db, { ...input, lines: moved })).rejects.toSatisfy(isOrderIdempotencyConflictError)
  })

  it('finds an order again that was saved before lines had amounts', async () => {
    const db = await freshDb()
    const input = plainOrder()
    const first = await save(db, input)
    const amounts = { shippingTaxMinor: 80n, lines: [
      { ...plain(mugs), title: 'Mug', paidMinor: 3001n, taxMinor: 479n }, { ...plain(laptop), paidMinor: 89999n, taxMinor: 14370n }] }
    expect(await save(db, { ...input, ...amounts })).toEqual(first)
  })
})

describe('an order from before the update', () => {
  it('is still there after pushSchema, with nothing made up', async () => {
    const db = await freshDb()
    const created = await save(db, plainOrder())
    await db.execute(sql`ALTER TABLE "order" DROP COLUMN paid_at, DROP COLUMN shipping_tax_minor, DROP COLUMN shipping_tax_evidence, DROP COLUMN tax_ref`)
    await db.execute(sql`ALTER TABLE order_line DROP COLUMN title, DROP COLUMN paid_minor, DROP COLUMN tax_minor, DROP COLUMN tax_evidence`)
    await db.execute(sql`UPDATE "order" SET status = 'paid', charge_ref = 'pi_1'`)
    await pushSchema(db)
    await pushSchema(db)
    expect(await getOrderById(db, system, created.id)).toEqual({ ...created, status: 'paid' })
  })
})
