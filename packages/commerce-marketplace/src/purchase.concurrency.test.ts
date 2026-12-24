import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { setInventory } from '@openprim/commerce-inventory'
import { createPromotion, promo } from '@openprim/commerce-promotions'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'
import { attribution, customer, deps, type PurchaseFixtureSchema, purchaseFixtureSchema, pushPurchaseFixture, request, resetPurchaseFixture, SKU_A, SKU_B,
  VENDOR_A, VENDOR_B } from './purchase-fixture.test-support.js'
import { preparePurchase } from './purchase.js'

describe('codes of expired purchases, several callers at once (real Postgres)', () => {
  let pg: Awaited<ReturnType<typeof startNativeProofDatabase<PurchaseFixtureSchema>>>
  beforeAll(async () => {
    pg = await startNativeProofDatabase(purchaseFixtureSchema, pushPurchaseFixture)
    await resetPurchaseFixture(pg.db)
    for (const [variantId, vendorId] of [[SKU_A, VENDOR_A], [SKU_B, VENDOR_B]] as const) {
      await pg.db.transaction((tx) => setInventory(tx, { variantId, quantityTotal: 1000, vendorId }))
    }
  }, 120_000)
  afterAll(async () => { await pg?.stop() }, 30_000)

  const shops = { a: { variantId: SKU_A, vendorId: VENDOR_A }, b: { variantId: SKU_B, vendorId: VENDOR_B } }
  async function code() {
    const text = crypto.randomUUID().toUpperCase()
    await pg.db.transaction((tx) => createPromotion(tx, { vendorId: null }, { operationId: text, recipientUserIds: [],
      definition: { code: text, kind: 'percentage', percent: 10, scope: { kind: 'all' }, eligibility: {}, active: true, perUserCap: 1 } }))
    const uses = async () => (await pg.db.select().from(promo).where(eq(promo.code, text)))[0]?.uses
    return { text, uses }
  }
  /** A buyer who buys in one of the two shops, so that two of them don't wait for the same seller. */
  async function buyer({ variantId, vendorId }: { variantId: string; vendorId: string }) {
    const id = crypto.randomUUID()
    await pg.db.insert(customer).values({ id, status: 'active', member: false, phone: id, canonicalEmail: id, visitor: id })
    return (promotion: string, holdSeconds = 900) => {
      const config = deps()
      config.markets[0]!.holdSeconds = holdSeconds
      const input = { ...request(crypto.randomUUID()), lines: [{ variantId, qty: 1 }], deliveries: [{ vendorId, serviceId: 'standard' }], promotion: { code: promotion, vendorId: null } }
      return pg.db.transaction((tx) => preparePurchase(tx, config, { userId: id, capabilities: [] }, input, attribution))
    }
  }
  const SHORT = 3
  const expired = () => new Promise((resolve) => setTimeout(resolve, SHORT * 1000 + 100))

  it('lets two buyers swap their codes without waiting for each other', async () => {
    const [one, two] = [await code(), await code()]
    const pairs = await Promise.all(Array.from({ length: 5 }, async () => ({ ada: await buyer(shops.a), ben: await buyer(shops.b) })))
    for (const { ada, ben } of pairs) {
      await ada(one.text, SHORT)
      await ben(two.text, SHORT)
    }
    await expired()
    for (const { ada, ben } of pairs) {
      const bought = await Promise.all([ada(two.text), ben(one.text)])
      expect(bought.map(({ state }) => state)).toEqual(['ready', 'ready'])
    }
    expect([await one.uses(), await two.uses()]).toEqual([5, 5])
  })

  it('gives the code to one of two purchases of the same buyer', async () => {
    const { text, uses } = await code()
    const buy = await buyer(shops.a)
    await buy(text, SHORT)
    await expired()
    const answers = await Promise.allSettled([buy(text), buy(text)])
    expect(answers.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected'])
    for (const answer of answers) if (answer.status === 'rejected') expect(answer.reason).toMatchObject({ code: 'PURCHASE_UNAVAILABLE', field: 'promotion' })
    expect(await uses()).toBe(1)
  })
})
