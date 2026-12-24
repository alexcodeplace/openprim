import { and, asc, eq, exists, gt, ilike, isNull, lte, or, sql } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { getProductsByIds, product, variant, variantPrice } from '@openprim/commerce-catalog'
import { vendor, type MarketplaceDbSchema } from '../schema.js'
import type { MarketplaceCatalogInput, MarketplaceCatalogItem, MarketplaceCatalogMarket, MarketplaceCatalogPage, MarketplaceCatalogProductInput } from './types.js'
import { integrity, safely } from './errors.js'
import { listInput, productInput } from './input.js'

type Candidate = { productId: string; sellerId: string; sellerName: string }
function publicSelection(scope: MarketplaceCatalogMarket, now: Date) {
  return and(eq(vendor.status, 'approved'), eq(product.status, 'active'),
    or(isNull(product.availableFrom), lte(product.availableFrom, now)),
    or(isNull(product.availableUntil), gt(product.availableUntil, now)),
    exists(sql`(SELECT ${variant.id} FROM ${variant}
      INNER JOIN ${variantPrice} ON ${eq(variantPrice.variantId, variant.id)}
      WHERE ${and(eq(variant.productId, product.id), eq(variant.status, 'active'),
        eq(variantPrice.currency, scope.currency), eq(variantPrice.priceMode, scope.priceMode))})`))
}
async function hydrate<S extends MarketplaceDbSchema>(q: Querier<S>, candidates: Candidate[], scope: MarketplaceCatalogMarket, now: Date): Promise<MarketplaceCatalogItem[]> {
  const products = await getProductsByIds(q, candidates.map(item => item.productId), { audience: 'public', now })
  const byId = new Map(candidates.map(item => [item.productId, item]))
  const result: MarketplaceCatalogItem[] = []
  for (const value of products) {
    const source = byId.get(value.id)
    integrity(source !== undefined && source.sellerId === value.vendorId && typeof source.sellerName === 'string' && source.sellerName.length > 0)
    const variants = value.variants.flatMap(item => {
      const prices = item.prices.filter(price => price.currency === scope.currency && price.priceMode === scope.priceMode)
      integrity(prices.length <= 1)
      for (const price of prices) integrity(typeof price.amount === 'bigint' && price.amount >= 0n && price.amount <= 9223372036854775807n)
      return prices.length ? [{ ...item, prices }] : []
    })
    // Concurrent publication or price withdrawal yields no public price, never a synthesized zero.
    if (variants.length) result.push({ product: { ...value, variants }, vendor: { id: source.sellerId, name: source.sellerName } })
  }
  return result
}
/** Bounded public snapshot, not permission to charge: native checkout revalidates and reserves its source. */
export async function listPublicMarketplaceProducts<S extends MarketplaceDbSchema>(q: Querier<S>, value: MarketplaceCatalogInput): Promise<MarketplaceCatalogPage> {
  const input = listInput(value), now = new Date()
  return safely(async () => {
    const pattern = input.query === undefined ? undefined : `%${input.query.replace(/[\\%_]/g, '\\$&')}%`
    const rows = await q.select({ productId: product.id, sellerId: vendor.id, sellerName: vendor.name }).from(product)
      .innerJoin(vendor, eq(vendor.id, product.vendorId)).where(and(publicSelection(input, now),
        input.cursor ? gt(product.id, input.cursor) : undefined,
        input.vendorId === undefined ? undefined : eq(vendor.id, input.vendorId),
        input.kind === undefined ? undefined : eq(product.kind, input.kind),
        pattern === undefined ? undefined : ilike(product.title, pattern)))
      .orderBy(asc(product.id)).limit(input.limit + 1)
    const selected = rows.slice(0, input.limit), last = selected.at(-1)
    return { items: await hydrate(q, selected, input, now), nextCursor: rows.length > input.limit && last ? last.productId : null }
  })
}
/** The same SQL publication/seller/price predicate protects direct public product lookups. */
export async function getPublicMarketplaceProduct<S extends MarketplaceDbSchema>(q: Querier<S>, value: MarketplaceCatalogProductInput): Promise<MarketplaceCatalogItem | null> {
  const input = productInput(value), now = new Date()
  return safely(async () => {
    const rows = await q.select({ productId: product.id, sellerId: vendor.id, sellerName: vendor.name }).from(product)
      .innerJoin(vendor, eq(vendor.id, product.vendorId)).where(and(eq(product.id, input.productId), publicSelection(input, now))).limit(1)
    const items = await hydrate(q, rows, input, now)
    return items[0] ?? null
  })
}
