import { describe, expect, it } from 'vitest'
import { createPgliteClient } from '@openprim/db/pglite'
import { applyPromo } from './apply.js'
import { pushSchema } from './migrate.js'
import { promo, promotionsSchema } from './schema.js'
import type { DiscountableCart, DiscountLine, DiscountResult, Promo } from './types.js'

const PROMO_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

function basePromo(overrides: Partial<Promo> = {}): Promo {
  return {
    id: PROMO_ID,
    code: 'SAVE10',
    kind: 'percentage',
    valueBps: 1000,
    scope: { kind: 'all' },
    eligibility: {},
    funder: 'platform',
    active: true,
    vendorId: null,
    ...overrides,
  }
}

function line(
  lineId: string,
  unitPrice: bigint,
  qty: number,
  extras: Partial<DiscountLine> = {},
): DiscountLine {
  return { lineId, unitPrice, qty, vendorId: null, ...extras }
}

function cart(lines: DiscountLine[]): DiscountableCart {
  return { currency: 'USD', lines }
}

function scopedSubtotal(lines: DiscountLine[]): bigint {
  return lines.reduce((sum, entry) => sum + entry.unitPrice * BigInt(entry.qty), 0n)
}

function assertMoneyInvariants(result: DiscountResult, scopedValue: bigint): void {
  const sum = result.perLine.reduce((acc, entry) => acc + entry.amount, 0n)
  expect(sum).toBe(result.total)
  for (const { amount } of result.perLine) {
    expect(amount >= 0n).toBe(true)
  }
  expect(result.total <= scopedValue).toBe(true)
}

async function freshDb() {
  const db = createPgliteClient({ schema: promotionsSchema })
  await pushSchema(db)
  return db
}

describe('secaudit-promotions-* conformance', () => {
  it('secaudit-promotions-discount-sum-exact', () => {
    const cases: Array<{ promo: Promo; lines: DiscountLine[] }> = [
      {
        promo: basePromo({ valueBps: 1000 }),
        lines: [line('line-c', 333n, 1), line('line-a', 333n, 1), line('line-b', 333n, 1)],
      },
      {
        promo: basePromo({
          kind: 'fixed',
          valueBps: undefined,
          valueAmount: 7n,
          currency: 'USD',
        }),
        lines: [line('line-a', 20n, 1), line('line-b', 50n, 1), line('line-c', 30n, 1)],
      },
      {
        promo: basePromo({
          kind: 'bogo',
          valueBps: undefined,
          bogo: { buyQty: 2, getQty: 1 },
        }),
        lines: [
          line('expensive', 1000n, 2, { productId: 'p1' }),
          line('cheap', 100n, 4, { productId: 'p2' }),
        ],
      },
    ]

    for (const { promo: p, lines: cartLines } of cases) {
      const scoped = scopedSubtotal(cartLines)
      const result = applyPromo(p, cart(cartLines))
      const sum = result.perLine.reduce((acc, entry) => acc + entry.amount, 0n)
      expect(sum).toBe(result.total)
      assertMoneyInvariants(result, scoped)
    }
  })

  it('secaudit-promotions-no-overdiscount', () => {
    const cases: Array<{ promo: Promo; lines: DiscountLine[] }> = [
      {
        promo: basePromo({ valueBps: 1000 }),
        lines: [line('line-1', 5000n, 1)],
      },
      {
        promo: basePromo({
          kind: 'fixed',
          valueBps: undefined,
          valueAmount: 5000n,
          currency: 'USD',
        }),
        lines: [line('line-1', 3000n, 1)],
      },
      {
        promo: basePromo({
          kind: 'bogo',
          valueBps: undefined,
          bogo: { buyQty: 1, getQty: 1 },
        }),
        lines: [line('line-a', 200n, 2), line('line-b', 100n, 2)],
      },
    ]

    for (const { promo: p, lines: cartLines } of cases) {
      const scoped = scopedSubtotal(cartLines)
      const result = applyPromo(p, cart(cartLines))
      assertMoneyInvariants(result, scoped)
    }
  })

  it('secaudit-promotions-check-constraints', async () => {
    const db = await freshDb()
    const base = {
      id: PROMO_ID,
      code: 'CHK',
      kind: 'percentage' as const,
      scope: { kind: 'all' as const },
      eligibility: {},
      funder: 'platform' as const,
      vendorId: null,
      active: true,
    }

    await expect(
      db.insert(promo).values({ ...base, valueBps: 20_000 }),
    ).rejects.toThrow()

    await expect(
      db.insert(promo).values({ ...base, id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', valueBps: 0 }),
    ).rejects.toThrow()

    await expect(
      db.insert(promo).values({
        ...base,
        id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        valueBps: 1000,
        maxUses: 0,
      }),
    ).rejects.toThrow()

    await expect(
      db.insert(promo).values({
        ...base,
        id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        valueBps: 1000,
        perUserCap: 0,
      }),
    ).rejects.toThrow()

    await expect(
      db.insert(promo).values({
        ...base,
        id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        kind: 'fixed',
        valueBps: null,
        valueAmount: -100n,
        currency: 'USD',
      }),
    ).rejects.toThrow()
  })
})
