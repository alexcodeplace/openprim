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
