/**
 * A shop with one seller, from the product to the paid order and the mail: catalog → cart → stock → checkout → mail.
 * The packages have tests of their own. This one is about how an app puts them together.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyToCart } from '@openprim/commerce-cart'
import { getProductBySlug, upsertProduct } from '@openprim/commerce-catalog'
import { replaceProductVariants } from '@openprim/commerce-catalog/variants'
import { buildChargeKey, failCheckout, isPaymentFailedError, PaymentFailedError, quoteCheckout, settleCheckout } from '@openprim/commerce-checkout'
import { getAvailability, inventoryItem, isOversoldError, setInventory } from '@openprim/commerce-inventory'
import { getOrderById, order } from '@openprim/commerce-orders'
import { createPromotion } from '@openprim/commerce-promotions'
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
  /** 10 % off, once for each buyer. */
  const addWelcomeCode = () => shop.db.transaction((tx) => createPromotion(tx, { vendorId: null }, {
    operationId: 'welcome',
    definition: { code: 'WELCOME', kind: 'percentage', percent: 10, scope: { kind: 'all' }, eligibility: {}, perUserCap: 1, active: true },
  }))
  const sold = async () => (await shop.db.select({ sold: inventoryItem.quantitySold }).from(inventoryItem))[0]?.sold

  it('sells a product with a promo code and shipping: it is paid and booked once, leaves the stock and the cart, and the buyer gets a mail', async () => {
    const { product, variantId } = await addKeyboard(10)
    expect((await getProductBySlug(shop.db, 'mechanical-keyboard', { audience: 'public' }))?.id).toBe(product.id)

    await addWelcomeCode()
    const cart = await addToCart(variantId)
    const input = { cart, buyerRef: { userId: buyer.userId }, currency: 'ILS', buyerCountry: 'IL', promoCode: 'welcome' }
    // The page of the cart. The buyer has to choose how it is shipped.
    expect(await quoteCheckout(shop.checkout, input)).toMatchObject({ subtotal: 11_800n, discount: 1_180n, shipping: null, promo: { ok: true } })
    const chosen = { ...input, delivery: { service: 'post' } }
    const { shipping, total } = await quoteCheckout(shop.checkout, chosen)
    expect([shipping, total]).toEqual([2_500n, 13_120n])

    const idempotencyKey = crypto.randomUUID()
    // The sums changed since the buyer saw them, so nothing is sold and nothing stays held.
    await expect(shop.pay({ ...chosen, total: total - 1n, idempotencyKey })).rejects.toMatchObject({ reason: 'TOTAL_CHANGED' })
    expect([await getAvailability(shop.db, variantId), await sold()]).toEqual([10, 0])
    const { orderId } = await shop.pay({ ...chosen, total, idempotencyKey })
    // The answer got lost, and the browser asks again.
    expect((await shop.pay({ ...chosen, total, idempotencyKey })).orderId).toBe(orderId)
    expect(payment.charges).toMatchObject([{ amount: 13_120n, currency: 'ILS' }])

    // The webhook of a provider can come twice.
    for (let i = 0; i < 2; i++) {
      expect((await settleCheckout(shop.checkout, orderId, `ref-${buildChargeKey(orderId)}`)).status).toBe('paid')
    }
    expect((await getOrderById(shop.db, buyer, orderId))?.status).toBe('paid')
    expect(await shop.db.select({ delta: ledgerEntries.delta }).from(ledgerEntries)).toEqual([{ delta: 13_120n }])
    expect([await getAvailability(shop.db, variantId), await sold()]).toEqual([9, 1])
    expect((await shop.carts.load({ userId: buyer.userId }))?.lines).toEqual([])
    expect(await quoteCheckout(shop.checkout, chosen)).toMatchObject({ discount: 0n, promo: { ok: false, reason: 'per_user_cap_reached' } })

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

    const cart = await addToCart(variantId)
    expect(await quoteCheckout(shop.checkout, {
      cart, buyerRef: { userId: buyer.userId }, currency: 'ILS', buyerCountry: 'IL', promoCode: 'NONE', delivery: { service: 'post' },
    })).toMatchObject({ discount: 0n, total: 14_300n, promo: { ok: false, reason: 'not_found' } })
  })

  it('leaves the order open when the card is refused, and gives back the goods and the code when the buyer gives up', async () => {
    const { variantId } = await addKeyboard(2)
    const cart = await addToCart(variantId)
    vi.spyOn(payment.provider, 'charge').mockRejectedValue(new PaymentFailedError('CARD_DECLINED'))

    await addWelcomeCode()
    const input = { cart, buyerRef: { userId: buyer.userId }, currency: 'ILS', buyerCountry: 'IL', promoCode: 'WELCOME', delivery: { service: 'post' } }
    await expect(shop.pay({ ...input, idempotencyKey: crypto.randomUUID() })).rejects.toSatisfy(isPaymentFailedError)

    const [open] = await shop.db.select().from(order)
    expect(open?.status).toBe('charging')
    expect(await shop.db.select().from(ledgerEntries)).toEqual([])
    expect(await getAvailability(shop.db, variantId)).toBe(1)

    expect(await failCheckout(shop.checkout, open!.id, 'the buyer gave up')).toBe(true)
    expect([await getAvailability(shop.db, variantId), await sold()]).toEqual([2, 0])
    expect((await quoteCheckout(shop.checkout, input)).promo).toEqual({ ok: true })
    expect((await shop.carts.load({ userId: buyer.userId }))?.lines).toHaveLength(1)
  })

  it('does not sell what is not there', async () => {
    const { variantId } = await addKeyboard(0)
    const cart = await addToCart(variantId)
    await expect(shop.pay({
      cart, buyerRef: { userId: buyer.userId }, currency: 'ILS', buyerCountry: 'IL', delivery: { service: 'post' }, idempotencyKey: crypto.randomUUID(),
    })).rejects.toSatisfy(isOversoldError)
  })
})
