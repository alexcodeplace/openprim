/**
 * A shop with one seller, from the product to the paid order and the mail: catalog → cart → stock → checkout → mail.
 * The packages have tests of their own. This one is about how an app puts them together.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyToCart } from '@openprim/commerce-cart'
import { getProductBySlug, upsertProduct } from '@openprim/commerce-catalog'
import { replaceProductVariants } from '@openprim/commerce-catalog/variants'
import { buildChargeKey, isPaymentFailedError, PaymentFailedError, settleCheckout, startCheckout } from '@openprim/commerce-checkout'
import { getAvailability, isOversoldError, reserve, setInventory } from '@openprim/commerce-inventory'
import { getOrderById, order } from '@openprim/commerce-orders'
import { checkPromo } from '@openprim/commerce-promotions'
import { submitReview } from '@openprim/commerce-reviews'
import { createJobs } from '@openprim/jobs'
import { ledgerEntries } from '@openprim/ledger'
import type { Actor } from '@openprim/util/actor'
import { createCaptureProvider, type CaptureProvider } from '../src/blueprints/commerce/wiring/billing'
import { createStorefrontMailer } from '../src/blueprints/commerce-storefront/wiring/mail'
import { createProductIndex } from '../src/blueprints/commerce-storefront/wiring/search'
import { createShop, type Shop } from '../src/blueprints/commerce-storefront/wiring/shop'

/** What the sign-in returns. */
const buyer: Actor = { userId: '33333333-3333-4333-8333-333333333333', capabilities: [] }
const price = { currency: 'ILS', amount: 11_800n, priceMode: 'inclusive' as const }

type Confirmation = { orderId: string; email: string }
/** In an app this is `z.object({ orderId: z.string(), email: z.string() })`, for example. */
const confirmation = {
  '~standard': {
    version: 1 as const,
    vendor: 'shop',
    types: undefined as unknown as { input: Confirmation; output: Confirmation },
    validate: (value: unknown) => ({ value: value as Confirmation }),
  },
}

describe('blueprint: commerce-storefront — catalog → cart → stock → checkout → mail', () => {
  let shop: Shop
  let payment: CaptureProvider

  beforeEach(async () => {
    payment = createCaptureProvider()
    shop = await createShop(payment.provider)
  })
  afterEach(async () => { await shop.db.$client.close() })

  async function addKeyboard(stock: number) {
    const product = await upsertProduct(shop.db, {
      kind: 'physical', slug: 'mechanical-keyboard', title: 'Mechanical Keyboard', description: 'Hot-swappable switches.', status: 'active',
    })
    return shop.db.transaction(async (tx) => {
      const [variant] = await replaceProductVariants(tx, {
        productId: product.id, variants: [{ sku: 'keyboard', status: 'active', attributes: {}, prices: [price] }],
      })
      await setInventory(tx, { variantId: variant!.id, quantityTotal: stock })
      return { product, variantId: variant!.id }
    })
  }
  const addToCart = (variantId: string) =>
    applyToCart(shop.carts, { userId: buyer.userId }, { type: 'addLine', variantId, qty: 1, price, vendorId: null })
  const hold = (variantId: string, holderRef: string) =>
    shop.db.transaction((tx) => reserve(tx, { variantId, qty: 1, holderRef, now: new Date() }))

  it('sells a product: the order is paid and booked once, and the buyer gets a mail', async () => {
    const { product, variantId } = await addKeyboard(10)
    expect((await getProductBySlug(shop.db, 'mechanical-keyboard', { audience: 'public' }))?.id).toBe(product.id)

    const cart = await addToCart(variantId)
    const idempotencyKey = crypto.randomUUID()
    await hold(variantId, idempotencyKey)
    expect(await getAvailability(shop.db, variantId)).toBe(9)

    const input = { cart, buyerRef: { userId: buyer.userId }, currency: 'ILS', buyerCountry: 'IL', idempotencyKey }
    const { orderId } = await startCheckout(shop.checkout, input)
    expect(payment.charges).toMatchObject([{ amount: 11_800n, currency: 'ILS' }])

    // The webhook of a provider can come twice.
    for (let i = 0; i < 2; i++) {
      expect((await settleCheckout(shop.checkout, orderId, `ref-${buildChargeKey(orderId)}`)).status).toBe('paid')
    }
    expect((await getOrderById(shop.db, buyer, orderId))?.status).toBe('paid')
    expect(await shop.db.select({ delta: ledgerEntries.delta }).from(ledgerEntries)).toEqual([{ delta: 11_800n }])

    const { mail, captured } = createStorefrontMailer()
    const jobs = createJobs({
      db: shop.db,
      handlers: {
        'order.confirmation': {
          schema: confirmation,
          run: async ({ orderId, email }) => {
            await mail.send({ from: 'store@test.local', to: email, subject: `Order ${orderId} confirmed`, text: 'Thanks for your order.' })
          },
        },
      },
    })
    await jobs.add(shop.db, 'order.confirmation', { orderId, email: 'buyer@test.local' })
    expect(await jobs.run()).toEqual({ done: 1, failed: 0 })
    expect(captured.map((message) => message.subject)).toEqual([`Order ${orderId} confirmed`])

    const review = await submitReview(
      shop.db,
      { productId: product.id, userId: buyer.userId, purchaseId: orderId, vendorId: null, rating: 5, body: 'Solid build quality.' },
      { verifiedPurchase: { hasPurchased: async (userId, productId) => userId === buyer.userId && productId === product.id } },
    )
    expect(review).toMatchObject({ productId: product.id, status: 'pending' })
  })

  it('finds the product, and says why a promo code does not work', async () => {
    const { product, variantId } = await addKeyboard(1)
    const index = createProductIndex()
    index.add({ id: product.id, title: product.title, description: product.description ?? '' })
    expect((await index.search('Mechanical')).groups[0]?.hits).toHaveLength(1)

    const lines = [{ lineId: variantId, unitPrice: price.amount, qty: 1, vendorId: null, productId: product.id }]
    expect(await checkPromo(shop.db, { code: 'NONE', userId: buyer.userId, cart: { currency: 'ILS', lines } })).toEqual({ ok: false, reason: 'not_found' })
  })

  it('leaves the order open when the card is refused, and books nothing', async () => {
    const { variantId } = await addKeyboard(2)
    const cart = await addToCart(variantId)
    const refuses = { ...shop.checkout, provider: { ...payment.provider, charge: async () => { throw new PaymentFailedError('CARD_DECLINED') } } }

    await expect(startCheckout(refuses, {
      cart, buyerRef: { userId: buyer.userId }, currency: 'ILS', buyerCountry: 'IL', idempotencyKey: crypto.randomUUID(),
    })).rejects.toSatisfy(isPaymentFailedError)

    expect((await shop.db.select().from(order)).map((row) => row.status)).toEqual(['charging'])
    expect(await shop.db.select().from(ledgerEntries)).toEqual([])
    expect(await getAvailability(shop.db, variantId)).toBe(2)
  })

  it('does not sell what is not there', async () => {
    const { variantId } = await addKeyboard(0)
    await expect(hold(variantId, crypto.randomUUID())).rejects.toSatisfy(isOversoldError)
  })
})
