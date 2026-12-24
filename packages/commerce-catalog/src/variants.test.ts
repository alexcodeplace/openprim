import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { pglite } from '@openprim/db/pglite'
import type { PostgresTransaction } from '@openprim/db'
import { pushSchema } from './migrate.js'
import { getProductById, getProductBySlug, listProducts } from './reads.js'
import { catalogSchema, variant, variantPrice, type CatalogSchema } from './schema.js'
import { upsertProduct } from './writes.js'
import { prepareVariantInputs, replaceProductVariants, type VariantInput } from './variants.js'

describe('catalog variant lifecycle', () => {
  let db: ReturnType<typeof pglite<CatalogSchema>>
  beforeAll(async () => { db = pglite(catalogSchema); await pushSchema(db) })
  afterAll(async () => { await db?.$client.close() })
  const item = (sku: string, overrides: Partial<VariantInput> = {}): VariantInput => ({
    sku, status: 'active', attributes: { size: 'M' },
    prices: [{ currency: 'USD', amount: 1200n, priceMode: 'exclusive' }], ...overrides,
  })
  async function product() {
    return upsertProduct(db, { kind: 'physical', slug: `item-${crypto.randomUUID()}`, title: 'Item', status: 'active' })
  }
  async function replace(productId: string, variants: readonly VariantInput[]) {
    return db.transaction(tx => replaceProductVariants(tx, { productId, variants }))
  }

  it('creates exact multi-currency prices and returns a stable SKU-ordered snapshot', async () => {
    const p = await product()
    const result = await replace(p.id, [item('B'), item('A', { prices: [
      { currency: 'JPY', amount: 1500n, priceMode: 'inclusive' },
      { currency: 'USD', amount: 9_007_199_254_740_993n, priceMode: 'exclusive' },
    ] })])
    expect(result.map(v => v.sku)).toEqual(['A', 'B'])
    expect(result.every(v => v.productId === p.id && v.status === 'active')).toBe(true)
    expect(result[0]!.prices).toEqual(expect.arrayContaining([
      { currency: 'USD', amount: 9_007_199_254_740_993n, priceMode: 'exclusive' },
    ]))
    expect(new Set(result.map(v => v.id)).size).toBe(2)
  })

  it('retains IDs across same-SKU edits, explicit-ID renames, archive and reactivation', async () => {
    const p = await product()
    const first = await replace(p.id, [item('A'), item('B')])
    const a = first[0]!, b = first[1]!
    const edited = await replace(p.id, [item('A', { attributes: { size: 'L' } }), item('C', { id: b.id })])
    expect(edited.map(v => v.id)).toEqual([a.id, b.id])
    const archived = await replace(p.id, [item('A')])
    expect(archived.find(v => v.id === b.id)).toMatchObject({ sku: 'C', status: 'archived', prices: b.prices })
    const restored = await replace(p.id, [item('A'), item('C')])
    expect(restored.find(v => v.sku === 'C')).toMatchObject({ id: b.id, status: 'active' })
  })

  it('empty snapshot archives without deletion; all public reads hide archived variants', async () => {
    const p = await product()
    const first = await replace(p.id, [item('A')])
    const archived = await replace(p.id, [])
    expect(archived).toEqual(first.map(v => ({ ...v, status: 'archived' })))
    expect((await getProductById(db, p.id, { audience: 'public' }))?.variants).toEqual([])
    expect((await getProductBySlug(db, p.slug, { audience: 'public' }))?.variants).toEqual([])
    expect((await listProducts(db, { audience: 'public', entityIds: [p.id] })).items[0]?.variants).toEqual([])
    expect((await getProductById(db, p.id, { audience: 'admin' }))?.variants).toEqual(archived)
    expect(await db.select().from(variantPrice).where(eq(variantPrice.variantId, first[0]!.id))).toHaveLength(1)
  })

  it('rejects foreign and unknown explicit IDs without changing either product', async () => {
    const a = await product(), b = await product()
    const av = await replace(a.id, [item('A')]), bv = await replace(b.id, [item('B')])
    for (const id of [bv[0]!.id, crypto.randomUUID()]) {
      await expect(replace(a.id, [item('changed', { id })])).rejects.toMatchObject({ code: 'PRODUCT_VALIDATION', field: 'variantId' })
    }
    expect((await getProductById(db, a.id, { audience: 'admin' }))?.variants).toEqual(av)
    expect((await getProductById(db, b.id, { audience: 'admin' }))?.variants).toEqual(bv)
  })

  it('rejects ambiguous SKU renames and two inputs resolving to the same identity', async () => {
    const p = await product()
    const first = await replace(p.id, [item('A'), item('B')])
    const bad = [
      [item('B', { id: first[0]!.id }), item('A', { id: first[1]!.id })],
      [item('C', { id: first[0]!.id }), item('A')],
      [item('A'), item('A')],
      [item('A', { id: first[0]!.id }), item('B', { id: first[0]!.id.toUpperCase() })],
    ]
    for (const inputs of bad) await expect(replace(p.id, inputs)).rejects.toMatchObject({ code: 'PRODUCT_VALIDATION' })
    expect((await getProductById(db, p.id, { audience: 'admin' }))?.variants).toEqual(first)
  })

  it('validates every price, status and identifier before changing a snapshot', async () => {
    const p = await product(), first = await replace(p.id, [item('A')])
    const bad: unknown[] = [
      item(' '), item('nul\u0000sku'), item('bad\ud800sku'), item('x'.repeat(129)), item('A', { id: 'invalid' }),
      { ...item('A'), status: 'draft' }, item('A', { prices: [] }),
      item('A', { prices: [item('A').prices[0]!, item('A').prices[0]!] }),
      { ...item('A'), prices: [{ currency: 'usd', amount: 1n, priceMode: 'exclusive' }] },
      { ...item('A'), prices: [{ currency: 'USD', amount: -1n, priceMode: 'exclusive' }] },
      { ...item('A'), prices: [{ currency: 'USD', amount: 9_223_372_036_854_775_808n, priceMode: 'exclusive' }] },
      { ...item('A'), prices: [{ currency: 'USD', amount: 1, priceMode: 'exclusive' }] },
      { ...item('A'), prices: [{ currency: 'USD', amount: 1n, priceMode: 'unknown' }] }, null,
    ]
    for (const input of bad) await expect(replace(p.id, [input as VariantInput])).rejects.toMatchObject({ code: 'PRODUCT_VALIDATION' })
    await expect(replace('invalid', [])).rejects.toMatchObject({ code: 'PRODUCT_VALIDATION' })
    await expect(replace(crypto.randomUUID(), [])).rejects.toMatchObject({ code: 'PRODUCT_VALIDATION' })
    await expect(replace(p.id, Array.from({ length: 257 }, (_, n) => item(String(n))))).rejects.toMatchObject({ code: 'PRODUCT_VALIDATION' })
    await expect(replace(p.id, new Array<VariantInput>(1))).rejects.toMatchObject({ code: 'PRODUCT_VALIDATION' })
    expect((await getProductById(db, p.id, { audience: 'admin' }))?.variants).toEqual(first)
  })

  it('bounds JSON attributes and refuses lossy, cyclic, accessor and prototype-bearing values', async () => {
    const p = await product()
    const first = await replace(p.id, [item('A')])
    const cycle: Record<string, unknown> = {}; cycle.self = cycle
    let getterCalls = 0
    const accessor = Object.defineProperty({}, 'x', { enumerable: true, get() { getterCalls++; return 'x' } })
    let deep: Record<string, unknown> = {}; for (let i = 0; i < 9; i++) deep = { x: deep }
    const bad = [cycle, accessor, deep, { x: 'x'.repeat(16384) }, { x: undefined }, { x: 1n },
      { x: NaN }, { x: '\u0000' }, { x: '\ud800' }, { x: () => 1 }, { x: Symbol('x') }, { x: new Date() }, Object.create({ x: 1 }),
      JSON.parse('{"x":{"__proto__":{"polluted":true}}}'), { [Symbol('x')]: 1 }, { x: new Array(3) }]
    for (const attributes of bad) await expect(replace(p.id, [item('A', { attributes })])).rejects.toMatchObject({ code: 'PRODUCT_VALIDATION', field: 'attributes' })
    expect(getterCalls).toBe(0)
    expect((await getProductById(db, p.id, { audience: 'admin' }))?.variants).toEqual(first)
    const valid = { labels: ['one', null, true, 12], nested: { text: '商品😀' } }
    expect((await replace(p.id, [item('A', { attributes: valid })]))[0]!.attributes).toEqual(valid)
  })

  it('copies the validated input before awaiting database locks', async () => {
    const p = await product()
    const input = item('A')
    const saved = await db.transaction(async tx => {
      const pending = replaceProductVariants(tx, { productId: p.id, variants: [input] })
      input.sku = 'tampered'; input.prices[0]!.amount = 9999n; input.attributes.size = 'tampered'
      return pending
    })
    expect(saved[0]).toMatchObject({ sku: 'A', attributes: { size: 'M' }, prices: [{ amount: 1200n }] })
  })

  it('rolls back earlier variant and price writes when a later database write fails', async () => {
    const p = await product(), first = await replace(p.id, [item('A'), item('B')])
    await db.execute(sql`ALTER TABLE variant_price ADD CONSTRAINT test_catalog_price_failure CHECK (amount <> 7777)`)
    try {
      await expect(replace(p.id, [item('A', { prices: [{ currency: 'USD', amount: 5000n, priceMode: 'exclusive' }] }),
        item('B', { prices: [{ currency: 'USD', amount: 7777n, priceMode: 'exclusive' }] })])).rejects.toThrow()
      expect((await getProductById(db, p.id, { audience: 'admin' }))?.variants).toEqual(first)
    } finally { await db.execute(sql`ALTER TABLE variant_price DROP CONSTRAINT test_catalog_price_failure`) }
  })

  it('rejects plain, forged and expired transaction handles', async () => {
    const p = await product()
    let expired: PostgresTransaction<CatalogSchema> | undefined
    await db.transaction(async tx => { expired = tx })
    for (const value of [db, {}, expired]) {
      await expect(replaceProductVariants(value as PostgresTransaction<CatalogSchema>, { productId: p.id, variants: [item('A')] }))
        .rejects.toMatchObject({ code: 'transaction-capability', reason: 'inactive' })
    }
    expect((await getProductById(db, p.id, { audience: 'admin' }))?.variants).toEqual([])
  })
})


describe('prepareVariantInputs public composition contract', () => {
  it('validates and deep-copies a complete snapshot without mutating its caller', () => {
    const original: VariantInput[] = [{ sku: 'A', status: 'active', attributes: { values: ['first'] },
      prices: [{ currency: 'USD', amount: 100n, priceMode: 'exclusive' }] }]
    const prepared = prepareVariantInputs(original)
    original[0]!.prices[0]!.amount = 900n
    original[0]!.attributes.values = ['changed']
    expect(prepared).toEqual([{ sku: 'A', status: 'active', attributes: { values: ['first'] },
      prices: [{ currency: 'USD', amount: 100n, priceMode: 'exclusive' }] }])
  })
  it('rejects malformed snapshots with the same typed catalog validation contract', () => {
    expect(() => prepareVariantInputs([{ sku: '', status: 'active', attributes: {}, prices: [] }]))
      .toThrowError(expect.objectContaining({ code: 'PRODUCT_VALIDATION' }))
    expect(prepareVariantInputs([])).toEqual([])
  })
})
