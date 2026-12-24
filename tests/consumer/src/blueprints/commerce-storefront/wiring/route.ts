/**
 * What the pages of the shop ask for, all at one address. In the browser, `httpCalls('/api/shop')` of `@openprim/util/calls/browser` calls it.
 *
 * A guest has a cart, too, behind a cookie. It goes over to them with the first request after they signed in, however they did that. To pay
 * and to see their orders, they have to be signed in.
 */
import { applyToCart, cartReduce, type Cart, type CartOwner } from '@openprim/commerce-cart'
import { getProductById, resolvePrice } from '@openprim/commerce-catalog'
import { isCheckoutValidationError, quoteCheckout } from '@openprim/commerce-checkout'
import { listOrders } from '@openprim/commerce-orders'
import type { Actor } from '@openprim/util/actor'
import { handleCalls, maybe, number, openRead, openWrite, orNull, read, refusal, text, write, type Reads } from '@openprim/util/calls'
import { ORIGIN, type SignIn } from './auth.js'
import type { Shop } from './shop.js'

const CURRENCY = 'ILS'
const GUEST_CART = /(?:^|;\s*)guest_cart=([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})(?:;|$)/
const guestCookie = (cartId: string, seconds: number) => `guest_cart=${cartId}; Max-Age=${seconds}; Path=/; HttpOnly; Secure; SameSite=Lax`

const TEXTS = {
  CART_VALIDATION: 'Please check what you chose and how many.',
  NO_PRICE_FOR_CURRENCY: 'This is not for sale at the moment.',
  CHECKOUT_VALIDATION: 'Something in your order is different now. Please look at it again.',
  'CHECKOUT_VALIDATION.promoCode': 'This code does not work for your order.',
  'CHECKOUT_VALIDATION.delivery': 'Please choose how we send it.',
  EMPTY_CART: 'Your cart is empty. If you have just paid, you find it under "My orders".',
  CHECKOUT_REQUEST_CONFLICT: 'Your order is different now. Please look at it again.',
  PAYMENT_UNCLEAR: 'You may have paid already. Please wait a minute, and look at your orders before you try again.',
  OVERSOLD: 'Somebody was faster, and this is sold out.',
  PAYMENT_FAILED: 'We do not know yet if you paid. Please look at your orders before you try again.',
}

/** JSON has no bigint, so amounts go over the line as text. */
const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (_key, part: unknown) => (typeof part === 'bigint' ? String(part) : part)))
const amount: Reads<bigint> = (value, field) => {
  const digits = text(value, field)
  if (!/^\d{1,15}$/.test(digits)) throw refusal('INVALID_INPUT', 422, field)
  return BigInt(digits)
}

export function createShopRoute({ db, carts, checkout, pay }: Shop, { auth }: Pick<SignIn, 'auth'>) {
  async function ownerOf(request: Request, user: Actor | null, answer: Headers): Promise<CartOwner> {
    const guestCart = GUEST_CART.exec(request.headers.get('cookie') ?? '')?.[1]
    if (user) {
      if (guestCart) {
        await carts.merge(guestCart, user.userId)
        answer.append('set-cookie', guestCookie('', 0))
      }
      return { userId: user.userId }
    }
    if (guestCart) return { cartId: guestCart }
    const cartId = crypto.randomUUID()
    // Only with a change. A page can ask for the cart at the moment when the first thing goes in, and a second cookie would lose that cart.
    if (request.method === 'POST') answer.append('set-cookie', guestCookie(cartId, 30 * 24 * 60 * 60))
    return { cartId }
  }

  /** What the buyer chose on the page of the cart. Everything that it costs, the server works out. */
  const choice = { service: maybe(text), promoCode: maybe(text) }
  async function orderOf({ userId }: Actor, { service, promoCode }: { service?: string; promoCode?: string }) {
    const cart: Cart = await carts.load({ userId }) ?? { id: '', currency: CURRENCY, lines: [], subtotal: 0n }
    return { cart, buyerRef: { userId }, currency: CURRENCY, buyerCountry: 'IL', promoCode, delivery: service ? { service } : undefined }
  }

  /** The price in the cart is the one that the buyer saw. When the catalog has another one, the cart gets it, and they look again. */
  async function orLookAgain<T>({ userId }: Actor, sums: Promise<T>): Promise<T> {
    try {
      return await sums
    } catch (error) {
      // What was paid has left the cart, for example in another tab.
      if (isCheckoutValidationError(error) && error.reason === 'EMPTY_CART') throw refusal('EMPTY_CART', 409)
      const stale = isCheckoutValidationError(error) ? error.stale : undefined
      if (stale) {
        await carts.update({ userId }, (cart) => cart.lines.reduce((left, { variantId, qty, price, vendorId }) => {
          const now = stale.updated.find((each) => each.variantId === variantId && each.was === price.amount)?.now
          if (now === undefined && !stale.removed.includes(variantId)) return left
          const without = cartReduce(left, { type: 'removeLine', variantId })
          return now === undefined ? without : cartReduce(without, { type: 'addLine', variantId, qty, price: { ...price, amount: now }, vendorId })
        }, cart))
      }
      throw error
    }
  }

  return (request: Request): Promise<Response> => {
    let owner: CartOwner
    return handleCalls(request, {
      origin: ORIGIN,
      async actor(answer) {
        const user = await auth.getSession(request, answer)
        owner = await ownerOf(request, user, answer)
        return user
      },
      texts: TEXTS,
    }, {
      cart: openRead({}, async () => wire(await carts.load(owner))),
      addToCart: openWrite({ productId: text, variantId: text, qty: number }, async ({ productId, variantId, qty }) => {
        // The browser says what and how many. The price comes from the catalog.
        const product = await getProductById(db, productId, { audience: 'public' })
        const variant = product?.variants.find(({ id }) => id === variantId)
        if (!variant) throw refusal('INVALID_INPUT', 422, 'variantId')
        return wire(await applyToCart(carts, owner, { type: 'addLine', variantId, qty, price: resolvePrice(variant, CURRENCY) }))
      }),
      setQty: openWrite({ variantId: text, qty: number }, async ({ variantId, qty }) =>
        wire(await applyToCart(carts, owner, qty === 0 ? { type: 'removeLine', variantId } : { type: 'setQty', variantId, qty }))),

      quote: read(choice, async (chosen, user) => wire(await orLookAgain(user, quoteCheckout(checkout, await orderOf(user, chosen))))),
      pay: write({ ...choice, total: amount, idempotencyKey: text }, async ({ total, idempotencyKey, ...chosen }, user) =>
        orLookAgain(user, pay({ ...await orderOf(user, chosen), total, idempotencyKey }))),
      // What they bought themselves, also when they are staff and may see all orders.
      myOrders: read({ cursor: maybe(orNull(text)) }, async ({ cursor }, { userId }) => wire(await listOrders(db, { userId, capabilities: [] }, { cursor }))),
    })
  }
}
