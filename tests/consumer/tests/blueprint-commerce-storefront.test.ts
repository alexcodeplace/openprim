/**
 * A shop with one seller, from the product to the paid order and the mail: catalog → cart → stock → checkout → mail. The first test goes
 * through its pages: a guest fills a cart, makes an account, pays and looks at their orders.
 * The packages have tests of their own. This one is about how an app puts them together.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyToCart } from '@openprim/commerce-cart'
import { getProductBySlug, upsertProduct, variantPrice } from '@openprim/commerce-catalog'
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
import { createSignIn, ORIGIN } from '../src/blueprints/commerce-storefront/wiring/auth'
import { createStorefrontMailer } from '../src/blueprints/commerce-storefront/wiring/mail'
import { createShopRoute } from '../src/blueprints/commerce-storefront/wiring/route'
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

  /** A browser on the pages of the shop. It keeps the cookies, and says where a request comes from. */
  function openBrowser() {
    const { mail, captured } = createStorefrontMailer()
    const work: Promise<void>[] = []
    const signIn = createSignIn(shop, { mail, background: (sending) => { work.push(sending) }, secrets: { jwt: 'only for this test', pepper: 'also only for this test' } })
    const shopRoute = createShopRoute(shop, signIn)
    const cookies = new Map<string, string>()

    async function send(route: (request: Request) => Promise<Response>, path: string, method: string, body?: unknown) {
      const cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join('; ')
      const response = await route(new Request(`${ORIGIN}${path}`, {
        method, headers: { origin: ORIGIN, cookie, 'cf-connecting-ip': '203.0.113.7' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }))
      for (const line of response.headers.getSetCookie()) {
        const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(line) ?? []
        if (/; Max-Age=0(?:;|$)/.test(line)) cookies.delete(name)
        else cookies.set(name, value)
      }
      const answer = await response.text()
      return { status: response.status, answer: (answer ? JSON.parse(answer) : null) as Record<string, any> | null }
    }
    return {
      cookies, captured,
      account: (method: 'GET' | 'POST' | 'DELETE', body?: unknown) => send(signIn.route, '/api/auth', method, body),
      read: (call: string, input: unknown = {}) => send(shopRoute, `/api/shop?call=${call}&input=${encodeURIComponent(JSON.stringify(input))}`, 'GET'),
      write: (call: string, input: unknown) => send(shopRoute, `/api/shop?call=${call}`, 'POST', input),
      /** What the shop sent by email, once it is sent. */
      mails: async () => { await Promise.all(work); return captured.map(({ text }) => String(text)) },
    }
  }

  it('keeps the cart of a guest who makes an account, lets them pay, and shows them their orders', async () => {
    const { product, variantId } = await addKeyboard(3)
    const page = openBrowser()
    expect(await page.read('cart')).toEqual({ status: 200, answer: { cart: null } })
    // Looking makes no cart, so it can't take the place of the one that another request makes at the same moment.
    expect(page.cookies.has('guest_cart')).toBe(false)
    const added = await page.write('addToCart', { productId: product.id, variantId, qty: 1 })
    expect(added.answer?.addToCart).toMatchObject({ lines: [{ variantId, qty: 1, price: { amount: '11800' } }], subtotal: '11800' })
    expect(await page.write('setQty', { variantId, qty: 2 })).toMatchObject({ status: 200, answer: { setQty: { subtotal: '23600' } } })
    expect(page.cookies.has('guest_cart')).toBe(true)
    for (const refused of [await page.read('myOrders'), await page.read('quote')]) {
      expect(refused).toMatchObject({ status: 401, answer: { error: { code: 'INVALID_SESSION' } } })
    }

    // A new account: the email has a link, and the password is chosen behind it.
    const email = 'ada@example.com', password = 'a long password'
    expect((await page.account('POST', { action: 'sign-up', email })).status).toBe(202)
    const token = /#token=(\S+)/.exec((await page.mails())[0] ?? '')?.[1]
    expect((await page.account('POST', { action: 'reset-password', token, password })).status).toBe(204)
    expect((await page.account('POST', { action: 'sign-in', email, password: 'another one' })).status).toBe(401)
    const { answer: signedIn } = await page.account('POST', { action: 'sign-in', email, password })
    const userId: string = signedIn?.user.userId

    expect(await page.read('cart')).toMatchObject({ answer: { cart: { lines: [{ variantId, qty: 2 }] } } })
    expect(page.cookies.has('guest_cart')).toBe(false)
    expect((await shop.carts.load({ userId }))?.lines).toHaveLength(1)

    const choice = { service: 'post' }
    // The price changes and changes back. Each time the buyer is told once, and finds the new one in the cart.
    for (const [amount, subtotal] of [[12_000n, '24000'], [11_800n, '23600']] as const) {
      await shop.db.update(variantPrice).set({ amount })
      expect(await page.read('quote', choice)).toMatchObject({ status: 409, answer: { error: { code: 'CHECKOUT_VALIDATION' } } })
      expect(await page.read('cart')).toMatchObject({ answer: { cart: { lines: [{ variantId, qty: 2 }], subtotal } } })
    }
    const { answer: quoted } = await page.read('quote', choice)
    expect(quoted?.quote).toMatchObject({ subtotal: '23600', shipping: '0', total: '23600' })
    const order = { ...choice, total: quoted?.quote.total, idempotencyKey: crypto.randomUUID() }
    const { answer: paid } = await page.write('pay', order)
    // The answer got lost, and the browser asks again.
    expect(await page.write('pay', order)).toEqual({ status: 200, answer: paid })
    expect(payment.charges).toMatchObject([{ amount: 23_600n, currency: 'ILS' }])
    expect([await getAvailability(shop.db, variantId), await sold()]).toEqual([1, 2])

    const { answer: mine } = await page.read('myOrders')
    expect(mine?.myOrders).toMatchObject({
      items: [{ id: paid?.pay.orderId, status: 'paid', total: '23600', lines: [{ title: 'Mechanical Keyboard', qty: 2 }] }], nextCursor: null,
    })
    expect(await page.read('cart')).toMatchObject({ answer: { cart: { lines: [] } } })
    // Another tab still shows the cart as it was.
    for (const late of [await page.write('pay', { ...order, idempotencyKey: crypto.randomUUID() }), await page.read('quote', choice)]) {
      expect(late).toMatchObject({ status: 409, answer: { error: { code: 'EMPTY_CART', message: expect.stringContaining('My orders') } } })
    }

    expect((await page.account('DELETE')).status).toBe(204)
    expect((await page.read('myOrders')).status).toBe(401)
    expect(await page.read('cart')).toMatchObject({ answer: { cart: null } })
  })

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

  it('takes only what was bought out of the cart when the buyer raises the number while they pay', async () => {
    const { variantId } = await addKeyboard(5)
    const cart = await addToCart(variantId)
    vi.spyOn(payment.provider, 'charge').mockRejectedValue(new PaymentFailedError('no answer yet'))
    await expect(shop.pay({
      cart, buyerRef: { userId: buyer.userId }, currency: 'ILS', buyerCountry: 'IL', delivery: { service: 'post' }, idempotencyKey: crypto.randomUUID(),
    })).rejects.toSatisfy(isPaymentFailedError)
    await applyToCart(shop.carts, { userId: buyer.userId }, { type: 'setQty', variantId, qty: 3 })

    // The money came all the same.
    const [open] = await shop.db.select().from(order)
    for (let i = 0; i < 2; i++) await settleCheckout(shop.checkout, open!.id, `ref-${buildChargeKey(open!.id)}`)
    expect((await shop.carts.load({ userId: buyer.userId }))?.lines).toMatchObject([{ variantId, qty: 2 }])
  })

  it('takes the money once when the buyer presses "pay" in two tabs at the same moment', async () => {
    const { variantId } = await addKeyboard(3)
    const cart = await addToCart(variantId)
    const input = { cart, buyerRef: { userId: buyer.userId }, currency: 'ILS', buyerCountry: 'IL', delivery: { service: 'post' } }
    const tabs = await Promise.allSettled([1, 2].map(() => shop.pay({ ...input, idempotencyKey: crypto.randomUUID() })))
    // The other tab gets the same order, or has to ask again in a moment.
    expect(tabs.some(({ status }) => status === 'fulfilled')).toBe(true)
    for (const tab of tabs) if (tab.status === 'rejected') expect(tab.reason).toMatchObject({ code: 'PAYMENT_UNCLEAR' })
    expect(payment.charges).toHaveLength(1)
    expect([await getAvailability(shop.db, variantId), await sold()]).toEqual([2, 1])
  })

  it('does not sell what is not there', async () => {
    const { variantId } = await addKeyboard(0)
    const cart = await addToCart(variantId)
    await expect(shop.pay({
      cart, buyerRef: { userId: buyer.userId }, currency: 'ILS', buyerCountry: 'IL', delivery: { service: 'post' }, idempotencyKey: crypto.randomUUID(),
    })).rejects.toSatisfy(isOversoldError)
  })
})
