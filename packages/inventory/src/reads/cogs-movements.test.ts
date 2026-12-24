import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { postAdjustment } from '../post-adjustment.js'
import { postIssue } from '../post-issue.js'
import { postReceipt } from '../post-receipt.js'
import { recordCount } from '../record-count.js'
import { reverseMovement } from '../reverse-movement.js'
import { transferStock } from '../transfer-stock.js'
import { getCogs, getMovements } from './cogs-movements.js'
import { getValuation } from './on-hand-valuation.js'
import {
  AVG_ITEM_ID,
  LOCATION_A,
  LOCATION_B,
  NOW,
  TENANT_ID,
  freshDb,
  seedItem,
  seedLocation,
} from '../test-helpers.js'

describe('cogs and movement reads', () => {
  it('reads cogs totals and filtered movements from stock_movement', async () => {
    const db = await freshDb()
    await seedLocation(db, LOCATION_A)
    await seedItem(db, AVG_ITEM_ID, 'weighted_average')

    await postReceipt(db, {
      tenantId: TENANT_ID,
      itemId: AVG_ITEM_ID,
      locationId: LOCATION_A,
      qty: 4,
      unitCost: 6,
      occurredAt: new Date('2026-07-04T10:00:00.000Z'),
    })
    await postIssue(db, {
      tenantId: TENANT_ID,
      itemId: AVG_ITEM_ID,
      locationId: LOCATION_A,
      qty: 2,
      holderRef: 'issue-cogs',
      occurredAt: NOW,
      method: 'weighted_average',
      allowNegative: false,
    })

    const cogs = await getCogs(db, {
      tenantId: TENANT_ID,
      from: new Date('2026-07-04T00:00:00.000Z'),
      to: new Date('2026-07-05T00:00:00.000Z'),
      itemId: AVG_ITEM_ID,
    })
    const movements = await getMovements(db, {
      tenantId: TENANT_ID,
      itemId: AVG_ITEM_ID,
      locationId: LOCATION_A,
    })

    expect(cogs.total).toBe('12')
    expect(movements).toHaveLength(2)
    expect(movements[1]?.kind).toBe('issue')
  })
})

/** A shop with two warehouses and one item. The hours are those of one day. */
async function shop(method: 'fifo' | 'weighted_average') {
  const db = await freshDb()
  await seedLocation(db, LOCATION_A)
  await seedLocation(db, LOCATION_B)
  await seedItem(db, AVG_ITEM_ID, method)
  const item = { tenantId: TENANT_ID, itemId: AVG_ITEM_ID }
  const at = (hour: number) => new Date(Date.UTC(2026, 6, 4, hour))
  // `reverseMovement` posts with the time of the clock.
  const later = new Date('2100-01-01T00:00:00.000Z')

  return {
    db,
    receive: (locationId: string, qty: number, unitCost: number, hour: number, holderRef?: string) =>
      postReceipt(db, { ...item, locationId, qty, unitCost, holderRef, occurredAt: at(hour) }),
    sell: (locationId: string, qty: number, hour: number, holderRef?: string) =>
      postIssue(db, { ...item, locationId, qty, holderRef, method, occurredAt: at(hour) }),
    transfer: (qty: number, hour: number) =>
      transferStock(db, {
        ...item,
        fromLocationId: LOCATION_A,
        toLocationId: LOCATION_B,
        qty,
        holderRef: 'transfer',
        occurredAt: at(hour),
      }),
    adjust: (qtyDelta: number, unitCost: number | undefined, hour: number, holderRef: string) =>
      postAdjustment(db, { ...item, locationId: LOCATION_A, qtyDelta, unitCost, holderRef, reason: 'wrong price', occurredAt: at(hour) }),
    writeOff: (qty: number, hour: number) =>
      postAdjustment(db, { ...item, locationId: LOCATION_A, qtyDelta: -qty, reason: 'broken', occurredAt: at(hour) }),
    count: (countedQty: number, hour: number) =>
      recordCount(db, {
        tenantId: TENANT_ID,
        locationId: LOCATION_A,
        holderRef: 'count',
        lines: [{ itemId: AVG_ITEM_ID, countedQty }],
        occurredAt: at(hour),
      }),
    reverse: (holderRef: string) => reverseMovement(db, { tenantId: TENANT_ID, holderRef }),
    movements: () => getMovements(db, item),
    stockIn: async (locationId: string) => Number(Number((await getValuation(db, { ...item, locationId, asOf: later })).value).toFixed(3)),
    cogsUntil: async (hour: number) => Number((await getCogs(db, { ...item, from: at(0), to: at(hour) })).total),
    stockAt: async (hour: number) => Number((await getValuation(db, { ...item, asOf: at(hour) })).value),
    /** Together they are what the goods cost that came in. */
    books: async () => ({
      cogs: Number((await getCogs(db, { ...item, from: at(0), to: later })).total),
      stock: Number(Number((await getValuation(db, { ...item, asOf: later })).value).toFixed(3)),
    }),
  }
}

describe.each(['fifo', 'weighted_average'] as const)('cost of goods and value of stock, %s', (method) => {
  it('a transfer before a sale is no sale', async () => {
    const { receive, transfer, sell, books } = await shop(method)
    await receive(LOCATION_A, 10, 5, 8)
    await transfer(4, 9)
    expect(await books()).toEqual({ cogs: 0, stock: 50 })
    await sell(LOCATION_B, 3, 10)
    expect(await books()).toEqual({ cogs: 15, stock: 35 })
  })

  it('a transfer after a sale is no sale', async () => {
    const { receive, transfer, sell, books } = await shop(method)
    await receive(LOCATION_A, 10, 5, 8)
    await sell(LOCATION_A, 3, 9)
    await transfer(4, 10)
    expect(await books()).toEqual({ cogs: 15, stock: 35 })
  })

  it('a transfer brings the cost of what was sold before it arrived', async () => {
    const { receive, transfer, sell, books } = await shop(method)
    await receive(LOCATION_A, 10, 5, 8)
    await sell(LOCATION_B, 3, 9)
    await transfer(4, 10)
    expect(await books()).toEqual({ cogs: 15, stock: 35 })
  })

  it('a receipt corrects only the part of a sale that was not there', async () => {
    const { receive, sell, books } = await shop(method)
    await receive(LOCATION_A, 2, 3, 8)
    await receive(LOCATION_A, 1, 6, 9)
    await sell(LOCATION_A, 5, 10, 'sale')
    await receive(LOCATION_A, 4, 7, 11)
    expect(await books()).toEqual({ cogs: 26, stock: 14 })
  })

  it('receipts correct the sales in turn, with a reference or without', async () => {
    const { receive, sell, books } = await shop(method)
    await sell(LOCATION_A, 3, 8, 'first')
    await sell(LOCATION_A, 2, 9)
    await receive(LOCATION_A, 4, 7, 10)
    expect((await books()).cogs).toBe(28)
    await receive(LOCATION_A, 3, 9, 11)
    expect(await books()).toEqual({ cogs: 37, stock: 18 })
  })

  it('the same receipt posted twice corrects once', async () => {
    const { receive, sell, movements, books } = await shop(method)
    await sell(LOCATION_A, 2, 8, 'sale')
    await receive(LOCATION_A, 5, 7, 9, 'receipt')
    await receive(LOCATION_A, 5, 7, 9, 'receipt')
    expect(await movements()).toHaveLength(3)
    expect(await books()).toEqual({ cogs: 14, stock: 21 })
  })

  it('a reversed sale costs nothing', async () => {
    const { receive, sell, reverse, books } = await shop(method)
    await receive(LOCATION_A, 10, 5, 8)
    await sell(LOCATION_A, 3, 9, 'sale')
    await reverse('sale')
    expect(await books()).toEqual({ cogs: 0, stock: 50 })
    await reverse('sale:reversed')
    expect(await books()).toEqual({ cogs: 15, stock: 35 })
  })

  it('a reversed sale comes back at its corrected cost', async () => {
    const { receive, sell, reverse, books } = await shop(method)
    await sell(LOCATION_A, 2, 8, 'sale')
    await receive(LOCATION_A, 5, 7, 9)
    await reverse('sale')
    expect(await books()).toEqual({ cogs: 0, stock: 35 })
  })

  it('a sale that is reversed before all of its goods came costs nothing', async () => {
    const { receive, sell, reverse, books } = await shop(method)
    await receive(LOCATION_A, 1, 5, 8)
    await sell(LOCATION_A, 6, 9, 'sale')
    // One was there for 5, and five are missing. Three of them come for 7 each.
    await receive(LOCATION_A, 3, 7, 10)
    await reverse('sale')
    expect(await books()).toEqual({ cogs: 0, stock: 26 })
  })

  it('a reversed sale gives back what was there at its cost', async () => {
    const { receive, sell, reverse, books } = await shop(method)
    await receive(LOCATION_A, 2, 3, 8)
    await receive(LOCATION_A, 1, 6, 9)
    await sell(LOCATION_A, 5, 10, 'sale')
    await reverse('sale')
    expect(await books()).toEqual({ cogs: 0, stock: 12 })
  })

  it('a reversed sale leaves another one waiting for its goods', async () => {
    const { receive, sell, reverse, books } = await shop(method)
    await sell(LOCATION_A, 2, 8, 'waiting')
    await sell(LOCATION_A, 3, 9, 'cancelled')
    await reverse('cancelled')
    await receive(LOCATION_A, 2, 9, 10)
    expect(await books()).toEqual({ cogs: 18, stock: 0 })
    await reverse('waiting')
    expect(await books()).toEqual({ cogs: 0, stock: 18 })
  })

  it('a later sale that is reversed changes nothing for one that waits for its goods', async () => {
    const { receive, sell, reverse, books } = await shop(method)
    await receive(LOCATION_A, 1, 5, 8)
    await sell(LOCATION_A, 3, 9, 'waiting')
    await receive(LOCATION_A, 1, 9, 10)
    await sell(LOCATION_A, 2, 11, 'cancelled')
    await reverse('cancelled')
    // One for 5, one for 9, and one for 5 that is still a guess.
    expect(await books()).toEqual({ cogs: 19, stock: -5 })
  })

  it('while goods are missing, their cost is missing in the stock, too', async () => {
    const { receive, sell, books } = await shop(method)
    await receive(LOCATION_A, 2, 5, 8)
    await sell(LOCATION_A, 5, 9)
    expect(await books()).toEqual({ cogs: 25, stock: -15 })
  })

  it('goods that are entered late with an earlier date do not change the time before the sale', async () => {
    const { receive, sell, cogsUntil, stockAt, books } = await shop(method)
    await sell(LOCATION_A, 3, 12)
    await receive(LOCATION_A, 5, 7, 8)
    expect([await cogsUntil(10), await stockAt(10)]).toEqual([0, 35])
    expect(await books()).toEqual({ cogs: 21, stock: 14 })
  })

  it('a sale keeps its cost when cheaper goods are entered late', async () => {
    const { receive, sell, books } = await shop(method)
    await receive(LOCATION_A, 10, 5, 10)
    await sell(LOCATION_A, 4, 12)
    await receive(LOCATION_A, 10, 4, 8)
    expect(await books()).toEqual({ cogs: 20, stock: 70 })
  })

  it('a transfer that is reversed after a sale leaves that sale with the cost of the next goods', async () => {
    const { receive, transfer, sell, reverse, books } = await shop(method)
    await receive(LOCATION_A, 10, 5, 8)
    await transfer(4, 9)
    await sell(LOCATION_B, 3, 10)
    await reverse('transfer')
    await receive(LOCATION_B, 3, 9, 12)
    expect(await books()).toEqual({ cogs: 27, stock: 50 })
  })

  it('a sale and a write-off with the same reference both get their goods', async () => {
    const { receive, sell, writeOff, movements, books } = await shop(method)
    await sell(LOCATION_A, 2, 8, 'broken')
    await writeOff(2, 9)
    await receive(LOCATION_A, 5, 7, 10)
    // Three movements and two corrections.
    expect(await movements()).toHaveLength(5)
    expect(await books()).toEqual({ cogs: 14, stock: 7 })
  })

  it('a sale that version 0.1.8 corrected is not corrected again', async () => {
    const { db, receive, sell, reverse, books } = await shop(method)
    await sell(LOCATION_A, 2, 8)
    await sell(LOCATION_A, 3, 9, 'corrected')
    // That version left out sales without a reference: it gave these three goods to the second sale.
    const receipt = crypto.randomUUID()
    const row = sql`${TENANT_ID}::uuid, ${AVG_ITEM_ID}::uuid, ${LOCATION_A}::uuid, '2026-07-04T10:00:00Z'`
    await db.execute(sql`
      INSERT INTO stock_movement (tenant_id, item_id, location_id, occurred_at, id, kind, qty_delta, unit_cost, cogs_amount, holder_ref)
      VALUES (${row}, ${receipt}::uuid, 'receipt', 3, 7, null, null),
             (${row}, ${crypto.randomUUID()}::uuid, 'adjust', 0, 7, 21, ${`corrected:trueup:${receipt}:q:3`})
    `)
    await db.execute(sql`UPDATE stock_position SET qty_on_hand = -2`)

    await receive(LOCATION_A, 2, 9, 11)
    expect(await books()).toEqual({ cogs: 39, stock: 0 })
    await reverse('corrected')
    expect(await books()).toEqual({ cogs: 18, stock: 21 })
  })

  it('a reversed transfer keeps the value of the stock', async () => {
    const { receive, transfer, reverse, books } = await shop(method)
    await receive(LOCATION_A, 10, 5, 8)
    await receive(LOCATION_B, 4, 9, 8)
    await transfer(4, 9)
    expect(await books()).toEqual({ cogs: 0, stock: 86 })
    await reverse('transfer')
    expect(await books()).toEqual({ cogs: 0, stock: 86 })
  })

  it('write-offs and reversed receipts are no sales', async () => {
    const { receive, writeOff, reverse, books } = await shop(method)
    await receive(LOCATION_A, 10, 5, 8)
    await receive(LOCATION_A, 2, 5, 9, 'mistake')
    await reverse('mistake')
    await writeOff(1, 10)
    expect(await books()).toEqual({ cogs: 0, stock: 45 })
  })

  it('a reversed receipt goes out at the cost of the oldest goods, or at the average', async () => {
    const { receive, reverse, books } = await shop(method)
    await receive(LOCATION_A, 10, 5, 8)
    await receive(LOCATION_A, 2, 50, 9, 'mistake')
    await reverse('mistake')
    expect(await books()).toEqual({ cogs: 0, stock: method === 'fifo' ? 140 : 125 })
  })

  it('a wrong price is gone when what is left is taken out and booked in again', async () => {
    const { receive, sell, adjust, books } = await shop(method)
    await receive(LOCATION_A, 12, 50, 8)
    await sell(LOCATION_A, 2, 9)
    await adjust(-10, undefined, 10, 'price-out')
    await adjust(10, 5, 10, 'price-in')
    // What was sold keeps its cost.
    expect(await books()).toEqual({ cogs: 100, stock: 50 })
  })

  it('goods that were moved before their receipt was reversed are no sale', async () => {
    const { receive, transfer, reverse, books, stockIn } = await shop(method)
    await receive(LOCATION_A, 4, 50, 8, 'mistake')
    await transfer(4, 9)
    await reverse('mistake')
    await receive(LOCATION_A, 4, 5, 10)
    expect(await books()).toEqual({ cogs: 0, stock: 200 })
    expect([await stockIn(LOCATION_A), await stockIn(LOCATION_B)]).toEqual([0, 200])
  })

  it('a sale keeps its cost when other goods of a reversed receipt were moved', async () => {
    const { receive, transfer, sell, reverse, books } = await shop(method)
    await receive(LOCATION_A, 10, 50, 8, 'mistake')
    await sell(LOCATION_A, 1, 9)
    await transfer(9, 10)
    await reverse('mistake')
    await receive(LOCATION_A, 10, 5, 11)
    expect(await books()).toEqual({ cogs: 50, stock: 450 })
  })

  it('a sale after the reversal does not get the correction of goods that were moved before it', async () => {
    const { receive, transfer, sell, reverse, books } = await shop(method)
    await receive(LOCATION_A, 4, 50, 8, 'mistake')
    await transfer(4, 9)
    await reverse('mistake')
    await sell(LOCATION_A, 1, 10)
    await receive(LOCATION_A, 5, 5, 11)
    expect(await books()).toEqual({ cogs: 5, stock: 200 })
  })

  it('goods that were written off before their receipt was reversed are no sale', async () => {
    const { receive, writeOff, reverse, books } = await shop(method)
    await receive(LOCATION_A, 4, 50, 8, 'mistake')
    await writeOff(4, 9)
    await reverse('mistake')
    await receive(LOCATION_A, 4, 5, 10)
    expect(await books()).toEqual({ cogs: 0, stock: 0 })
  })

  it('what version 0.1.8 corrected for a reversed receipt stays out of the cost of goods', async () => {
    const { db, receive, sell, books } = await shop(method)
    await receive(LOCATION_A, 4, 50, 8, 'mistake')
    await sell(LOCATION_A, 3, 9)
    await db.execute(sql`
      INSERT INTO stock_movement (tenant_id, item_id, location_id, occurred_at, id, kind, qty_delta, unit_cost, cogs_amount, holder_ref)
      VALUES (${TENANT_ID}::uuid, ${AVG_ITEM_ID}::uuid, ${LOCATION_A}::uuid, '2026-07-04T10:00:00Z', ${crypto.randomUUID()}::uuid,
              'adjust', 0, 5, -180, ${`mistake:reversed:trueup:${crypto.randomUUID()}:q:4`})
    `)
    expect((await books()).cogs).toBe(150)
  })

  it('the first receipt can be reversed and posted again with the right price', async () => {
    const { receive, sell, reverse, books } = await shop(method)
    await receive(LOCATION_A, 2, 50, 8, 'mistake')
    await reverse('mistake')
    expect(await books()).toEqual({ cogs: 0, stock: 0 })
    await receive(LOCATION_A, 3, 5, 9)
    await sell(LOCATION_A, 2, 10)
    expect(await books()).toEqual({ cogs: 10, stock: 5 })
  })

  it('goods that are missing after a reversed receipt get the cost of the next ones', async () => {
    const { receive, sell, reverse, books } = await shop(method)
    await receive(LOCATION_A, 10, 5, 8)
    await receive(LOCATION_A, 2, 50, 9, 'mistake')
    await sell(LOCATION_A, 12, 10)
    await reverse('mistake')
    // Two are missing now, and the price of the last goods is the guess.
    expect(await books()).toEqual({ cogs: 150, stock: -100 })
    await receive(LOCATION_A, 2, 6, 11)
    expect(await books()).toEqual({ cogs: 62, stock: 0 })
  })

  it('a sale waits again when the receipt that brought its goods is reversed', async () => {
    const { receive, sell, reverse, books } = await shop(method)
    await sell(LOCATION_A, 3, 8)
    await receive(LOCATION_A, 5, 50, 9, 'mistake')
    await reverse('mistake')
    expect(await books()).toEqual({ cogs: 150, stock: -150 })
    await receive(LOCATION_A, 5, 7, 10)
    expect(await books()).toEqual({ cogs: 21, stock: 14 })
  })

  it('a receipt is back when its reversal is reversed', async () => {
    const { receive, sell, reverse, books } = await shop(method)
    await receive(LOCATION_A, 10, 5, 8)
    await receive(LOCATION_A, 2, 50, 9, 'right after all')
    await sell(LOCATION_A, 6, 10)
    await reverse('right after all')
    // Fifo sold six of the ten for 5. The average of all twelve is 12.5.
    expect(await books()).toEqual(method === 'fifo' ? { cogs: 30, stock: 110 } : { cogs: 75, stock: 50 })
    await reverse('right after all:reversed')
    expect(await books()).toEqual(method === 'fifo' ? { cogs: 30, stock: 120 } : { cogs: 75, stock: 75 })
  })

  it('goods that a count found missing count until the count is reversed', async () => {
    const { receive, count, reverse, books } = await shop(method)
    await receive(LOCATION_A, 10, 5, 8)
    await count(7, 9)
    expect(await books()).toEqual({ cogs: 15, stock: 35 })
    await reverse(`count:${AVG_ITEM_ID}:${LOCATION_A}`)
    expect(await books()).toEqual({ cogs: 0, stock: 50 })
  })

  it('a reversed count that found more goods is no sale', async () => {
    const { receive, count, reverse, books } = await shop(method)
    await receive(LOCATION_A, 10, 5, 8)
    await count(12, 9)
    await reverse(`count:${AVG_ITEM_ID}:${LOCATION_A}`)
    expect(await books()).toEqual({ cogs: 0, stock: 50 })
  })

  it('the value of an earlier hour stays when goods move later', async () => {
    const { receive, transfer, sell, stockAt } = await shop(method)
    await receive(LOCATION_A, 10, 5, 8)
    await transfer(4, 10)
    await sell(LOCATION_B, 3, 12)
    expect([await stockAt(9), await stockAt(11), await stockAt(13)]).toEqual([50, 50, 35])
  })
})

describe('fifo', () => {
  it('counts extra goods at the price of the last ones that were not reversed', async () => {
    const { receive, sell, reverse, count, books } = await shop('fifo')
    await receive(LOCATION_A, 10, 5, 8)
    await sell(LOCATION_A, 10, 9)
    await receive(LOCATION_A, 2, 50, 10, 'mistake')
    await reverse('mistake')
    await count(1, 11)
    expect(await books()).toEqual({ cogs: 50, stock: 5 })
  })

  it('sells the goods first that were posted first when they came at the same moment', async () => {
    const { receive, sell, books } = await shop('fifo')
    await receive(LOCATION_A, 5, 3, 8)
    await receive(LOCATION_A, 5, 9, 8)
    for (const hour of [9, 10]) await sell(LOCATION_A, 2, hour)
    expect(await books()).toEqual({ cogs: 12, stock: 48 })
  })

  it('has the right stock again where version 0.1.8 sold goods before they came', async () => {
    const { db, receive, sell, stockAt, cogsUntil } = await shop('fifo')
    await receive(LOCATION_A, 3, 5, 8)
    // Five are sold and ten come for 9 each. That version corrected all five, and kept ten in the layers although eight are left.
    const receipt = crypto.randomUUID()
    const item = sql`${TENANT_ID}::uuid, ${AVG_ITEM_ID}::uuid, ${LOCATION_A}::uuid`
    await db.execute(sql`UPDATE stock_cost_layer SET qty_remaining = 0`)
    await db.execute(sql`
      INSERT INTO stock_movement (tenant_id, item_id, location_id, occurred_at, id, kind, qty_delta, unit_cost, cogs_amount, pending_cost, holder_ref)
      VALUES (${item}, '2026-07-04T10:00:00Z', ${crypto.randomUUID()}::uuid, 'issue', -5, 5, 25, true, 'sale')
    `)
    await db.execute(sql`
      INSERT INTO stock_movement (tenant_id, item_id, location_id, occurred_at, id, kind, qty_delta, unit_cost, cogs_amount, holder_ref)
      VALUES (${item}, '2026-07-04T12:00:00Z', ${receipt}::uuid, 'receipt', 10, 9, null, null),
             (${item}, '2026-07-04T12:00:00Z', ${crypto.randomUUID()}::uuid, 'adjust', 0, 9, 20, ${`sale:trueup:${receipt}:q:5`})
    `)
    await db.execute(sql`
      INSERT INTO stock_cost_layer (tenant_id, item_id, location_id, id, receipt_movement_id, unit_cost, qty_remaining, created_at)
      VALUES (${item}, ${crypto.randomUUID()}::uuid, ${receipt}::uuid, 9, 10, '2026-07-04T12:00:00Z')
    `)

    // At eleven, two were missing: 15 came in, and 25 were booked for the sale.
    expect([await stockAt(9), await stockAt(11), await stockAt(13)]).toEqual([15, -10, 72])
    const before = await cogsUntil(13)
    await receive(LOCATION_A, 10, 4, 14)
    // The eight that are left for 9 each, and one for 4.
    await sell(LOCATION_A, 9, 15)
    expect((await cogsUntil(15)) - before).toBe(76)
    expect([await stockAt(9), await stockAt(11), await stockAt(13), await stockAt(15)]).toEqual([15, -10, 72, 36])
  })
})
