import { and, eq, inArray, notInArray } from 'drizzle-orm'
import { product, productCategory, variant, variantPrice } from '@openprim/commerce-catalog'
import { order, type NewOrder, type OrdersSchema, type OrderStatus } from '@openprim/commerce-orders'
import type { CheckPromoInput, PromoOffer } from '@openprim/commerce-promotions'
import type { PostgresTransaction, Querier } from '@openprim/db'
import { priceTaxedLines } from '@openprim/tax/line-pricing'
import { EU_VAT_SCHEDULES, IL_VAT_SCHEDULE, resolveVatRate } from '@openprim/tax/rates-table'
import { CheckoutSetupError, CheckoutValidationError } from './errors.js'
import type { CopiedCheckoutInput } from './request.js'
import type { CatalogEntry, CheckoutDeps, CheckoutQuote, ShippingRequest } from './types.js'
import { validateCheckout } from './validate.js'

/** The amounts of an order. In an order, all of them are without tax except `tax` and `total`. */
type OrderAmounts = Required<Pick<NewOrder, 'subtotal' | 'shipping' | 'shippingTaxMinor' | 'tax' | 'discount' | 'total' | 'lines' | 'splits'>>

type ProductEntry = CatalogEntry & { productId: string; vendorId: string | null; tags: string[] }

/** An order takes a name of 1 to 500 characters, and a product must not fail to sell because of a longer or an empty one. */
function nameOf(title = ''): { title?: string } {
  // Without half of an emoji at the end.
  const name = title.trim().slice(0, 500).replace(/[\uD800-\uDBFF]$/, '').trim()
  return name ? { title: name } : {}
}

/** Orders that nobody has paid. After any other one, the next isn't the first purchase. */
const UNPAID: OrderStatus[] = ['pending', 'charging', 'failed', 'cancelled']

/** The standard rate of the country today, in hundredths of a percent. */
function vatOf(country: string): number {
  const schedule = country === 'IL' ? IL_VAT_SCHEDULE : EU_VAT_SCHEDULES[country]
  if (!schedule) throw new CheckoutValidationError('UNKNOWN_COUNTRY')
  return Number(resolveVatRate(schedule, new Date().toISOString().slice(0, 10)))
}

async function readCatalog(db: Querier<OrdersSchema>, variantIds: string[], currency: string): Promise<ReadonlyMap<string, ProductEntry>> {
  const rows = await db.select({
    variantId: variant.id, productId: product.id, kind: product.kind, title: product.title, vendorId: product.vendorId, tags: product.tags,
    status: product.status, from: product.availableFrom, until: product.availableUntil, amount: variantPrice.amount, priceMode: variantPrice.priceMode,
  }).from(variant)
    .innerJoin(product, eq(product.id, variant.productId))
    .innerJoin(variantPrice, and(eq(variantPrice.variantId, variant.id), eq(variantPrice.currency, currency)))
    .where(and(inArray(variant.id, variantIds), eq(variant.status, 'active')))
  const now = new Date()
  return new Map(rows.map(({ variantId, status, from, until, amount, priceMode, ...entry }) => [variantId, {
    ...entry,
    available: status === 'active' && (from === null || from <= now) && (until === null || until > now),
    price: { amount, currency, priceMode },
  }]))
}

/** A tag can be any text in the catalog, and a promotion takes only clean ones. */
const cleanTags = (tags: string[]): string[] =>
  [...new Set(tags.map((tag) => tag.trim()))].filter((tag) => /^[^\x00-\x1f\x7f]{1,200}$/.test(tag)).slice(0, 256)

/** What the promotions have to know. A code of the shop is for its own products, because a seller doesn't pay for it. */
async function promoQuestion(
  db: Querier<OrdersSchema>, { cart, currency, buyerRef: { userId }, isMember }: CopiedCheckoutInput, code: string, catalog: ReadonlyMap<string, ProductEntry>,
): Promise<CheckPromoInput> {
  const own = cart.lines.flatMap(({ variantId, qty, price }) => {
    const { productId, vendorId, tags } = catalog.get(variantId)!
    return vendorId === null ? [{ lineId: variantId, unitPrice: price.amount, qty, vendorId, productId, tags: cleanTags(tags) }] : []
  })
  const categories = own.length === 0 ? [] : await db.select().from(productCategory).where(inArray(productCategory.productId, own.map(({ productId }) => productId)))
  const [bought] = await db.select({ id: order.id }).from(order).where(and(eq(order.buyerUserId, userId), notInArray(order.status, UNPAID))).limit(1)
  return {
    code, userId, isMember, isFirstPurchase: bought === undefined,
    cart: { currency, lines: own.map((line) => ({
      ...line, categoryIds: categories.filter(({ productId }) => productId === line.productId).map(({ categoryId }) => categoryId),
    })) },
  }
}

async function shippingCost<S extends OrdersSchema>(
  { shipping }: Pick<CheckoutDeps<S>, 'shipping'>, tx: PostgresTransaction<S>, request: ShippingRequest,
): Promise<bigint | null> {
  if (!shipping) {
    if (Object.keys(request.delivery).length === 0) return 0n
    throw new CheckoutSetupError('the buyer chose a way of shipping, so give the checkout `shipping`, which says what it costs')
  }
  const cost = await shipping(tx, request)
  if (cost !== null && (typeof cost !== 'bigint' || cost < 0n)) {
    throw new CheckoutSetupError('`shipping` has to return an amount such as 490n, or null when the buyer has to choose first')
  }
  return cost
}

/**
 * Works out what the buyer pays, from the catalog and the settings of the shop. `startCheckout` and `quoteCheckout` both ask here, so
 * the cart page shows what the order costs. `question` is for `redeemPromo`, when the code works.
 */
export async function priceCheckout<S extends OrdersSchema>(
  deps: Pick<CheckoutDeps<S>, 'shipping'>,
  tx: PostgresTransaction<S>,
  input: CopiedCheckoutInput,
  check: (question: CheckPromoInput) => Promise<PromoOffer>,
): Promise<{ amounts: OrderAmounts; quote: CheckoutQuote; question: CheckPromoInput | null }> {
  const db = tx as unknown as Querier<OrdersSchema>
  const { cart, currency, priceMode, buyerCountry, buyerRef, delivery } = input
  const rate = { basisPoints: vatOf(buyerCountry), jurisdiction: buyerCountry, ruleRef: 'standard' }
  const catalog = await readCatalog(db, cart.lines.map(({ variantId }) => variantId), currency)
  const valid = validateCheckout({ cart, catalog, currency })
  if (!valid.ok) throw new CheckoutValidationError(valid.error, valid.stale)

  const question = input.promoCode === null ? null : await promoQuestion(db, input, input.promoCode, catalog)
  const offer: PromoOffer | null = question && (question.cart.lines.length === 0 ? { ok: false, reason: 'out_of_scope' } : await check(question))
  const discount = offer?.ok ? offer.discount.total : 0n
  const off = new Map((offer?.ok ? offer.discount.perLine : []).map(({ lineId, amount }) => [lineId, amount]))

  const shipping = await shippingCost(deps, tx, {
    lines: cart.lines.map(({ variantId, qty, price }) => ({ variantId, qty, price, vendorId: catalog.get(variantId)!.vendorId, kind: catalog.get(variantId)!.kind })),
    subtotal: cart.subtotal, discount, currency, buyerRef, buyerCountry, delivery,
  })

  const taxed = { currency, priceMode, rate }
  const priced = priceTaxedLines({ currency, lines: [
    ...cart.lines.map(({ variantId, qty, price }) => ({ ...taxed, id: variantId, unitAmountMinor: price.amount, qty: qty, discountMinor: off.get(variantId) ?? 0n })),
    { ...taxed, id: 'shipping', unitAmountMinor: shipping ?? 0n, qty: 1, discountMinor: 0n },
  ] })
  const shipped = priced.lines[cart.lines.length]!

  const splits = new Map<string | null, bigint>()
  const give = (vendorId: string | null, amount: bigint) => { splits.set(vendorId, (splits.get(vendorId) ?? 0n) + amount) }
  const lines = cart.lines.map(({ variantId, qty }, index) => {
    const { unitNetMinor, originalNetMinor, totalMinor, taxMinor } = priced.lines[index]!
    // From the catalog, because a cart could name any seller.
    const { kind, vendorId, title } = catalog.get(variantId)!
    give(vendorId, totalMinor)
    return { variantId, kind, ...nameOf(title), qty, unitPrice: unitNetMinor, lineTotal: originalNetMinor, currency, vendorId, paidMinor: totalMinor, taxMinor }
  })
  if (shipped.totalMinor > 0n) give(null, shipped.totalMinor)

  return {
    question,
    amounts: {
      subtotal: priced.originalNetMinor - shipped.originalNetMinor, shipping: shipped.netMinor, shippingTaxMinor: shipped.taxMinor,
      tax: priced.taxMinor, discount: priced.discountNetMinor, total: priced.totalMinor, lines,
      // A seller gives back what they got, and the shop the rest.
      splits: [...splits].map(([vendorId, amount]) => ({ vendorId, amount, funder: vendorId === null ? 'platform' : 'vendor' })),
    },
    quote: {
      currency, priceMode, subtotal: cart.subtotal, discount, shipping, tax: priced.taxMinor, total: priced.totalMinor,
      promo: offer && (offer.ok ? { ok: true } : { ok: false, reason: offer.reason }),
    },
  }
}
