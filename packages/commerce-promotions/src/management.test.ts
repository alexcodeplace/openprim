import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { sql } from 'drizzle-orm'
import { createPgliteClient } from '@openprim/db/pglite'
import { isTransactionCapabilityError, type PostgresTransaction } from '@openprim/db'
import { isPromotionError, PromotionError } from './errors.js'
import { createPromotion, replacePromotion, sealPromotionPolicy, setPromotionActive } from './management.js'
import { pushSchema } from './migrate.js'
import { getPromotion, listPromotions } from './reads.js'
import { promo, promoRecipient, promotionsSchema as schema } from './schema.js'
import type { PromotionDefinition } from './types.js'

type Schema = typeof schema
const platform = { vendorId: null }
const vendor = { vendorId: 'seller-a' }
const otherVendor = { vendorId: 'seller-b' }
const buyer = 'buyer-a'
const otherBuyer = 'buyer-b'
let db: ReturnType<typeof createPgliteClient<Schema>>
function definition(code = 'WELCOME'): PromotionDefinition {
  return { code, kind: 'percentage', percent: 10, scope: { kind: 'all' }, eligibility: {}, active: true, maxUses: 10, perUserCap: 2 }
}
async function create(patch: Partial<PromotionDefinition> = {}, recipients: string[] = [], scope = platform as { vendorId: string | null }, operationId = 'create-one') {
  return db.transaction(tx => createPromotion(tx, scope, { operationId, definition: { ...definition(), ...patch }, recipientUserIds: recipients }))
}
beforeAll(async () => {
  db = createPgliteClient({ schema })
  await pushSchema(db)
})
beforeEach(async () => {
  await db.execute(sql`TRUNCATE promo_reservation_line, promo_reservation, promo_recipient, promo_user_usage, promo CASCADE`)
})
afterAll(async () => { await db?.$client.close() })

describe('promotions in the database', () => {
  it('creates namespace-scoped promotions with server IDs and derived funding, ignoring raw ownership fields', async () => {
    const injected = { ...definition(), id: crypto.randomUUID(), vendorId: otherVendor.vendorId, funder: 'platform' }
    const a = await db.transaction(tx => createPromotion(tx, vendor, { operationId: 'create-one', definition: injected, recipientUserIds: [] }))
    const b = await create()
    expect(a.promotion).toMatchObject({ vendorId: vendor.vendorId, funder: 'vendor', code: 'WELCOME' })
    expect(a.promotion.id).not.toBe(injected.id)
    expect(b.promotion).toMatchObject({ vendorId: null, funder: 'platform' })
    expect(a.promotion.id).not.toBe(b.promotion.id)
  })

  it('takes a percentage as a number or as text, with two decimals', async () => {
    for (const [index, percent] of [12.5, '12.5', '12.50', 0.01, 33.33, 100].entries()) {
      const { promotion } = await create({ code: `P${index}`, percent }, [], platform, `percent-${index}`)
      expect(promotion.percent).toBe(Number(percent))
      expect((await db.select().from(promo)).find(({ id }) => id === promotion.id)?.valueBps).toBe(Math.round(Number(percent) * 100))
    }
  })

  it('finds a promotion again that an earlier version made with the same operation', async () => {
    const { promotion } = await create()
    // The SHA-256 that 0.2 saved for this promotion. It had the percentage in hundredths, and the order of the fields counts:
    // {"owner":{"vendorId":null},"operationId":"create-one","definition":{"code":"WELCOME","kind":"percentage","scope":{"kind":"all"},
    // "eligibility":{},"active":true,"valueBps":1000,"maxUses":10,"perUserCap":2},"recipients":[]}
    const creationHash = 'a87f57b96c27af12c08a773cc23797f230397f5e6e7825877ae8b6a305a516b1'
    expect(await db.select().from(promo)).toMatchObject([{ creationHash }])
    expect((await create({ percent: '10.0' })).promotion.id).toBe(promotion.id)
    expect(await db.select().from(promo)).toHaveLength(1)
  })

  it('replays original create identity without reactivating and rejects changed payloads or code collisions', async () => {
    const created = await create()
    const scoped = { ...platform, promoId: created.promotion.id }
    await db.transaction(tx => setPromotionActive(tx, scoped, false))
    expect((await create()).promotion.active).toBe(false)
    await expect(create({ percent: 20 })).rejects.toMatchObject({ code: 'PROMOTION_CONFLICT' })
    await expect(create({}, [], platform, 'other-operation')).rejects.toMatchObject({ code: 'PROMOTION_CONFLICT' })
    expect(await db.select().from(promo)).toHaveLength(1)
  })

  it('reads and paginates only the authorized namespace and keeps code namespaces separate', async () => {
    const a = await create()
    await create({ code: 'SECOND' }, [], platform, 'second')
    const foreign = await create({}, [], vendor)
    expect(await getPromotion(db, { promoId: foreign.promotion.id, vendorId: null })).toBeNull()
    expect((await getPromotion(db, { promoId: a.promotion.id, vendorId: null }))?.uses).toBe(0)
    const page = await listPromotions(db, platform, { limit: 1 })
    expect(page.items).toHaveLength(1)
    expect(page.nextCursor).not.toBeNull()
    const next = await listPromotions(db, platform, { limit: 1, cursor: page.nextCursor! })
    expect(next.items).toHaveLength(1)
    expect(next.items[0]?.promotion.id).not.toBe(page.items[0]?.promotion.id)
    expect(next.nextCursor).toBeNull()
    expect([...page.items, ...next.items].every(row => row.promotion.vendorId === null)).toBe(true)
  })

  it('replaces unused policy and recipients atomically and keeps code immutable', async () => {
    const created = await create({ eligibility: { allowlistOnly: true } }, [buyer])
    const scoped = { ...platform, promoId: created.promotion.id }
    const changed = await db.transaction(tx => replacePromotion(tx, scoped, {
      definition: { ...definition(), percent: 20, eligibility: { allowlistOnly: true } }, recipientUserIds: [otherBuyer],
    }))
    expect(changed.recipientUserIds).toEqual([otherBuyer])
    expect(changed.promotion.percent).toBe(20)
    await expect(db.transaction(tx => replacePromotion(tx, scoped, { definition: definition('CHANGED'), recipientUserIds: [] })))
      .rejects.toMatchObject({ code: 'PROMOTION_CONFLICT' })
    expect((await getPromotion(db, scoped))?.recipientUserIds).toEqual([otherBuyer])
  })

  it('seals a composed policy once before any checkout and preserves activation as an independent control', async () => {
    const created = await create({ eligibility: { allowlistOnly: true } }, [buyer])
    const scoped = { ...platform, promoId: created.promotion.id }
    expect(created.sealedAt).toBeNull()
    const sealed = await db.transaction(tx => sealPromotionPolicy(tx, scoped))
    expect(sealed.sealedAt).toBeInstanceOf(Date)
    expect(sealed.uses).toBe(0)
    expect(await db.transaction(tx => sealPromotionPolicy(tx, scoped))).toEqual(sealed)
    await expect(db.transaction(tx => replacePromotion(tx, scoped, {
      definition: { ...definition(), percent: 20, eligibility: { allowlistOnly: true } }, recipientUserIds: [otherBuyer],
    }))).rejects.toMatchObject({ code: 'PROMOTION_POLICY_LOCKED' })
    const disabled = await db.transaction(tx => setPromotionActive(tx, scoped, false))
    expect(disabled.promotion.active).toBe(false)
    expect(disabled.sealedAt).toEqual(sealed.sealedAt)
    expect(disabled.recipientUserIds).toEqual([buyer])
    expect(await getPromotion(db, scoped)).toEqual(disabled)
    expect((await listPromotions(db, platform, { limit: 1 })).items[0]).toEqual(disabled)
    await pushSchema(db)
      expect(await db.transaction(tx => sealPromotionPolicy(tx, scoped))).toEqual(disabled)
    expect((await create({ eligibility: { allowlistOnly: true } }, [buyer])).sealedAt).toEqual(sealed.sealedAt)
  })

  it('cannot seal another namespace or bypass an authentic transaction', async () => {
    const created = await create()
    await expect(db.transaction(tx => sealPromotionPolicy(tx, { ...vendor, promoId: created.promotion.id })))
      .rejects.toMatchObject({ code: 'PROMOTION_NOT_FOUND' })
    await expect(sealPromotionPolicy(db as unknown as PostgresTransaction<Schema>, { ...platform, promoId: created.promotion.id }))
      .rejects.toSatisfy(isTransactionCapabilityError)
    expect((await getPromotion(db, { ...platform, promoId: created.promotion.id }))?.sealedAt).toBeNull()
  })

  it('rejects a missing seal write and rolls back a surrounding campaign creation', async () => {
    await db.execute(sql`CREATE FUNCTION reject_promotion_seal() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.sealed_at IS NOT NULL THEN RETURN NULL; END IF; RETURN NEW; END $$`)
    await db.execute(sql`CREATE TRIGGER reject_promotion_seal BEFORE UPDATE ON promo
      FOR EACH ROW EXECUTE FUNCTION reject_promotion_seal()`)
    try {
      await expect(db.transaction(async tx => {
        const created = await createPromotion(tx, platform, { operationId: 'atomic-gift',
          definition: { ...definition(), eligibility: { allowlistOnly: true } }, recipientUserIds: [buyer] })
        return sealPromotionPolicy(tx, { ...platform, promoId: created.promotion.id })
      })).rejects.toMatchObject({ code: 'PROMOTION_INTEGRITY', message: 'PROMOTION_INTEGRITY' })
      expect(await db.select().from(promo)).toHaveLength(0)
      expect(await db.select().from(promoRecipient)).toHaveLength(0)
    } finally {
      await db.execute(sql`DROP TRIGGER reject_promotion_seal ON promo`)
      await db.execute(sql`DROP FUNCTION reject_promotion_seal()`)
    }
    const created = await create()
    expect((await db.transaction(tx => sealPromotionPolicy(tx, { ...platform, promoId: created.promotion.id }))).sealedAt).toBeInstanceOf(Date)
  })

  it('rejects malformed seal targets and preserves vendor isolation on repeated seals', async () => {
    const created = await create({}, [], vendor)
    const scoped = { ...vendor, promoId: created.promotion.id }
    const sealed = await db.transaction(tx => sealPromotionPolicy(tx, scoped))
    expect(await db.transaction(tx => sealPromotionPolicy(tx, scoped))).toEqual(sealed)
    for (const wrong of [platform, otherVendor]) {
      await expect(db.transaction(tx => sealPromotionPolicy(tx, { ...wrong, promoId: created.promotion.id })))
        .rejects.toMatchObject({ code: 'PROMOTION_NOT_FOUND' })
    }
    await expect(db.transaction(tx => sealPromotionPolicy(tx, { ...vendor, promoId: crypto.randomUUID() })))
      .rejects.toMatchObject({ code: 'PROMOTION_NOT_FOUND' })
    await expect(db.transaction(tx => sealPromotionPolicy(tx, { ...vendor, promoId: 'malformed' })))
      .rejects.toMatchObject({ code: 'PROMOTION_INVALID_INPUT' })
    expect(await getPromotion(db, scoped)).toEqual(sealed)
  })

  it('rejects sparse recipient or scope arrays before any database effect', async () => {
    await expect(create({ eligibility: { allowlistOnly: true } }, new Array<string>(1)))
      .rejects.toMatchObject({ code: 'PROMOTION_INVALID_INPUT', field: 'recipientUserIds' })
    await expect(create({ scope: { kind: 'products', ids: new Array<string>(1) } }))
      .rejects.toMatchObject({ code: 'PROMOTION_INVALID_INPUT', field: 'scope.ids' })
    expect(await db.select().from(promo)).toHaveLength(0)
  })

  it('copies caller-owned definition and lists before waiting for writes', async () => {
    const input = { operationId: 'copied', definition: { ...definition(), eligibility: { allowlistOnly: true } }, recipientUserIds: [buyer] }
    const result = await db.transaction(async tx => {
      const pending = createPromotion(tx, platform, input)
      input.definition.percent = 99
      input.recipientUserIds[0] = otherBuyer
      return pending
    })
    expect(result.promotion.percent).toBe(10)
    expect(result.recipientUserIds).toEqual([buyer])
  })

  it.each([
    { kind: 'unknown' }, { percent: 0.015 }, { percent: NaN }, { percent: '10%' }, { percent: '' }, { percent: 100.01 }, { percent: 0 }, { valueBps: 1000, percent: undefined }, { valueAmount: -1n },
    { startsAt: new Date(NaN) }, { eligibility: { firstPurchaseOnly: true }, perUserCap: 2 },
    { maxUses: 2_147_483_648 }, { code: 'lowercase' },
  ])('rejects malformed definition without partial storage: %o', async patch => {
    await expect(create(patch as Partial<PromotionDefinition>)).rejects.toMatchObject({ code: 'PROMOTION_INVALID_INPUT' })
    expect(await db.select().from(promo)).toHaveLength(0)
  })

  it('enforces actual transaction capability and precise structural errors', async () => {
    await expect(createPromotion(db as unknown as PostgresTransaction<Schema>, platform, { operationId: 'wrong-handle', definition: definition(), recipientUserIds: [] }))
      .rejects.toSatisfy(isTransactionCapabilityError)
    const error = new PromotionError('PROMOTION_INVALID_INPUT', 'definition')
    expect(isPromotionError(error)).toBe(true)
    expect(isPromotionError({ name: error.name, code: error.code })).toBe(true)
    expect(isPromotionError({ name: error.name, code: 'UNKNOWN' })).toBe(false)
    expect(isPromotionError(null)).toBe(false)
  })
})
