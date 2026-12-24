import { cursorAfter, readCursor } from './cursor.js'
import { ProductValidationError } from './errors.js'
import { and, asc, count, eq, gt, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import {
  category,
  collection,
  product,
  productCategory,
  productCollection,
  variant,
  variantPrice,
  type CatalogSchema,
} from './schema.js'
import type { CatalogFilter, Page, Product, Variant, VariantPrice } from './types.js'

export const SLUG_RE = /^[a-z0-9-]+$/
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const DEFAULT_LIMIT = 20
const MAX_LIMIT = 100
/** Catalog's OWN cost-justified safe-`IN` bound — never mirror a sibling module's cap. */
const MAX_ENTITY_IDS = 256

export type ReadOpts = {
  audience: 'public' | 'admin'
  vendorId?: string
  now?: Date
}

type ProductRow = typeof product.$inferSelect

/** A6 visibility floor — enforced in SQL for public reads, never post-filtered in JS. */
function publicVisibilityPredicate(now: Date): SQL {
  return and(
    eq(product.status, 'active'),
    or(isNull(product.availableFrom), lte(product.availableFrom, now))!,
    or(isNull(product.availableUntil), gt(product.availableUntil, now))!,
  )!
}

function buildProductFilters(opts: ReadOpts): SQL[] {
  const filters: SQL[] = []
  if (opts.audience === 'public') {
    filters.push(publicVisibilityPredicate(opts.now ?? new Date()))
  }
  if (opts.vendorId !== undefined) {
    filters.push(eq(product.vendorId, opts.vendorId))
  }
  return filters
}

function toVariant(row: typeof variant.$inferSelect, prices: VariantPrice[]): Variant {
  return {
    id: row.id,
    productId: row.productId,
    sku: row.sku,
    status: row.status,
    attributes: row.attributes,
    prices,
  }
}

function toProduct(row: ProductRow, variants: Variant[]): Product {
  return {
    id: row.id,
    kind: row.kind,
    vendorId: row.vendorId ?? null,
    slug: row.slug,
    title: row.title,
    description: row.description ?? undefined,
    status: row.status,
    media: row.media,
    tags: row.tags,
    availableFrom: row.availableFrom ?? null,
    availableUntil: row.availableUntil ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    variants,
  }
}

async function hydrateProducts<S extends CatalogSchema>(db: Querier<S>, rows: ProductRow[], audience: ReadOpts['audience']): Promise<Product[]> {
  if (rows.length === 0) return []

  const productIds = rows.map((r) => r.id)
  const variantRows = await db.select().from(variant).where(and(
    inArray(variant.productId, productIds),
    audience === 'public' ? eq(variant.status, 'active') : undefined,
  )).orderBy(asc(variant.sku), asc(variant.id))
  const variantIds = variantRows.map((v) => v.id)

  const priceRows =
    variantIds.length > 0
      ? await db.select().from(variantPrice).where(inArray(variantPrice.variantId, variantIds))
      : []

  const pricesByVariant = new Map<string, VariantPrice[]>()
  for (const p of priceRows) {
    const list = pricesByVariant.get(p.variantId) ?? []
    list.push({ currency: p.currency, amount: p.amount, priceMode: p.priceMode })
    pricesByVariant.set(p.variantId, list)
  }

  const variantsByProduct = new Map<string, Variant[]>()
  for (const v of variantRows) {
    const list = variantsByProduct.get(v.productId) ?? []
    list.push(toVariant(v, pricesByVariant.get(v.id) ?? []))
    variantsByProduct.set(v.productId, list)
  }

  return rows.map((row) => toProduct(row, variantsByProduct.get(row.id) ?? []))
}

async function hydrateOne<S extends CatalogSchema>(db: Querier<S>, row: ProductRow, audience: ReadOpts['audience']): Promise<Product> {
  const [hydrated] = await hydrateProducts(db, [row], audience)
  return hydrated!
}

function listFilterClauses(
  filter: CatalogFilter,
  db: Querier<CatalogSchema>,
): { clauses: SQL[]; entityIdsCapped: boolean } {
  const clauses: SQL[] = []
  let entityIdsCapped = false
  const now = filter.now ?? new Date()

  if (filter.audience === 'public') {
    clauses.push(publicVisibilityPredicate(now))
  }
  if (filter.kind) clauses.push(eq(product.kind, filter.kind))
  if (filter.status) clauses.push(eq(product.status, filter.status))
  if (filter.vendorId !== undefined) clauses.push(eq(product.vendorId, filter.vendorId))
  if (filter.tag) {
    clauses.push(sql`${product.tags} @> ${JSON.stringify([filter.tag])}::jsonb`)
  }
  if (filter.category) {
    clauses.push(
      inArray(
        product.id,
        db
          .select({ id: productCategory.productId })
          .from(productCategory)
          .innerJoin(category, eq(category.id, productCategory.categoryId))
          .where(eq(category.slug, filter.category)),
      ),
    )
  }
  if (filter.collection) {
    clauses.push(
      inArray(
        product.id,
        db
          .select({ id: productCollection.productId })
          .from(productCollection)
          .innerJoin(collection, eq(collection.id, productCollection.collectionId))
          .where(eq(collection.slug, filter.collection)),
      ),
    )
  }
  if (filter.entityIds !== undefined) {
    const validAll = filter.entityIds.filter((id) => UUID_RE.test(id))
    const valid = validAll.slice(0, MAX_ENTITY_IDS)
    entityIdsCapped = validAll.length > MAX_ENTITY_IDS
    if (valid.length === 0) {
      clauses.push(sql`false`)
    } else {
      clauses.push(inArray(product.id, valid))
    }
  }
  return { clauses, entityIdsCapped }
}

export async function getProductBySlug(
  db: Querier<CatalogSchema>,
  slug: string,
  opts: ReadOpts,
): Promise<Product | null> {
  if (!SLUG_RE.test(slug)) return null

  const filters: SQL[] = [eq(product.slug, slug), ...buildProductFilters(opts)]
  const [row] = await db
    .select()
    .from(product)
    .where(and(...filters))
    .limit(1)

  return row ? hydrateOne(db, row, opts.audience) : null
}

export async function getProductById<S extends CatalogSchema>(
  db: Querier<S>,
  id: string,
  opts: ReadOpts,
): Promise<Product | null> {
  if (!UUID_RE.test(id)) return null

  const filters: SQL[] = [eq(product.id, id), ...buildProductFilters(opts)]
  const [row] = await db
    .select()
    .from(product)
    .where(and(...filters))
    .limit(1)

  return row ? hydrateOne(db, row, opts.audience) : null
}

/** A page of products, the oldest first, so that new ones come at the end and every product comes once. */
export async function listProducts(
  db: Querier<CatalogSchema>,
  filter: CatalogFilter,
): Promise<Page<Product>> {
  const { cursor, limit: wanted = DEFAULT_LIMIT } = filter
  const limit = wanted >= 1 ? Math.min(Math.floor(wanted), MAX_LIMIT) : DEFAULT_LIMIT
  const after = cursor === undefined || cursor === null ? null : readCursor(cursor) ?? invalidCursor()

  const { clauses, entityIdsCapped } = listFilterClauses(filter, db)
  const next = after && or(gt(product.createdAt, after.createdAt), and(eq(product.createdAt, after.createdAt), gt(product.id, after.id)))
  const rows = await db.select().from(product).where(and(...clauses, ...(next ? [next] : [])))
    .orderBy(asc(product.createdAt), asc(product.id)).limit(limit + 1)
  const page = rows.slice(0, limit), last = page.at(-1)
  const [counted] = filter.total ? await db.select({ value: count() }).from(product).where(and(...clauses)) : []

  return {
    items: await hydrateProducts(db, page, filter.audience),
    nextCursor: rows.length > limit && last ? cursorAfter(last) : null,
    ...(counted ? { total: counted.value } : {}),
    ...(entityIdsCapped ? { entityIdsCapped: true } : {}),
  }
}

function invalidCursor(): never {
  throw new ProductValidationError('cursor')
}

/** Copied bounded multi-product read over the same native public predicates and hydration. */
export async function getProductsByIds<S extends CatalogSchema>(db: Querier<S>, idsValue: readonly string[], options: ReadOpts): Promise<Product[]> {
  if (!Array.isArray(idsValue) || idsValue.length > MAX_ENTITY_IDS) throw new ProductValidationError('ids')
  if (!options || typeof options !== 'object' || Array.isArray(options)
    || (Object.getPrototypeOf(options) !== Object.prototype && Object.getPrototypeOf(options) !== null)
    || Reflect.ownKeys(options).some(key => !['audience', 'vendorId', 'now'].includes(String(key)))) throw new ProductValidationError('options')
  const ids = Array.from(idsValue, id => {
    if (typeof id !== 'string' || !UUID_RE.test(id)) throw new ProductValidationError('ids')
    return id.toLowerCase()
  })
  if (new Set(ids).size !== ids.length) throw new ProductValidationError('ids')
  const audience = options.audience, vendorId = options.vendorId
  if (audience !== 'public' && audience !== 'admin') throw new ProductValidationError('audience')
  if (vendorId !== undefined && (typeof vendorId !== 'string' || !UUID_RE.test(vendorId))) throw new ProductValidationError('vendorId')
  const value = options.now === undefined ? new Date() : options.now
  if (!(value instanceof Date) || !Number.isFinite(value.getTime()) || value.getUTCFullYear() < 1 || value.getUTCFullYear() > 9999) throw new ProductValidationError('now')
  const opts: ReadOpts = { audience, now: new Date(value.getTime()), ...(vendorId === undefined ? {} : { vendorId: vendorId.toLowerCase() }) }
  if (!ids.length) return []
  const rows = await db.select().from(product).where(and(inArray(product.id, ids), ...buildProductFilters(opts)))
  const byId = new Map(rows.map(row => [row.id, row]))
  const ordered = ids.flatMap(id => { const row = byId.get(id); return row ? [row] : [] })
  return hydrateProducts(db, ordered, audience)
}
