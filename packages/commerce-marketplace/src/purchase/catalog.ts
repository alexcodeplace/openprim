import { and, asc, eq, inArray } from 'drizzle-orm'
import type { PostgresTransaction } from '@openprim/db'
import { product, productCategory, variant, variantPrice } from '@openprim/commerce-catalog'
import { inventoryItem } from '@openprim/commerce-inventory'
import type { PurchaseDbSchema } from './schema.js'
import type { CheckoutVendorFacts, PreparePurchaseInput, PurchaseComposition, PurchaseMarket } from './types.js'
import type { LineRow, PurchaseSnapshot } from './rows.js'
import { vendors as copyVendors } from './config.js'
import { PurchaseError } from './errors.js'
import * as v from './validate.js'

export type CatalogLine = Omit<LineRow, 'purchaseId' | 'orderLineId' | 'stockReservationId'>
function available(row: typeof product.$inferSelect, now: Date): boolean {
  return row.status === 'active' && row.kind === 'physical' && row.vendorId !== null
    && (row.availableFrom === null || row.availableFrom <= now) && (row.availableUntil === null || row.availableUntil > now)
}
/** Parent product locks are shared with the existing price/variant editor, not a second catalog authority. */
export async function catalog<S extends PurchaseDbSchema>(tx: PostgresTransaction<S>, deps: PurchaseComposition<S>, input: PreparePurchaseInput,
  market: PurchaseMarket, now: Date): Promise<{ lines: CatalogLine[]; vendors: CheckoutVendorFacts[] }> {
  const ids = input.lines.map(item => item.variantId)
  const initial = await tx.select({ id: variant.id, productId: product.id, vendorId: product.vendorId }).from(variant)
    .innerJoin(product, eq(product.id, variant.productId)).where(inArray(variant.id, ids))
  if (initial.length !== ids.length || initial.some(item => item.vendorId === null)) throw new PurchaseError('PURCHASE_UNAVAILABLE', 'variant')
  const vendorIds = [...new Set(initial.map(item => item.vendorId!))].sort()
  if (input.deliveries.length !== vendorIds.length || input.deliveries.some(item => !vendorIds.includes(item.vendorId))) throw new PurchaseError('PURCHASE_UNAVAILABLE', 'delivery')
  const vendors = copyVendors(await deps.vendors.lockVendors(tx, vendorIds), vendorIds)
  if (vendors.some(item => item.status !== 'approved')) throw new PurchaseError('PURCHASE_UNAVAILABLE', 'vendor')
  const products = await tx.select().from(product).where(inArray(product.id, [...new Set(initial.map(item => item.productId))])).orderBy(asc(product.id)).for('update')
  const variants = await tx.select().from(variant).where(inArray(variant.id, ids)).orderBy(asc(variant.id)).for('update')
  const lines: CatalogLine[] = []
  for (const [position, item] of input.lines.entries()) {
    const current = variants.find(row => row.id === item.variantId)
    const parent = products.find(row => row.id === current?.productId)
    const original = initial.find(row => row.id === item.variantId)
    const seller = vendors.find(row => row.vendorId === parent?.vendorId)
    if (!current || !parent || !seller || !original || parent.id !== original.productId || parent.vendorId !== original.vendorId
      || current.status !== 'active' || !available(parent, now)) throw new PurchaseError('PURCHASE_UNAVAILABLE', 'variant')
    const [price] = await tx.select().from(variantPrice).where(and(eq(variantPrice.variantId, current.id), eq(variantPrice.currency, market.currency)))
    if (!price || price.priceMode !== market.priceMode) throw new PurchaseError('PURCHASE_UNAVAILABLE', 'price')
    const amount = v.money(price.amount, 'catalog.amount')
    v.money(amount * BigInt(item.quantity), 'catalog.lineTotal')
    const categories = await tx.select({ id: productCategory.categoryId }).from(productCategory).where(eq(productCategory.productId, parent.id)).orderBy(asc(productCategory.categoryId))
    const tags = v.array(parent.tags, 'tags', 256).map(tag => v.text(tag, 'tag', 200))
    if (categories.length > 256) throw new PurchaseError('PURCHASE_UNAVAILABLE', 'categories')
    lines.push({ position, variantId: current.id, productId: parent.id, vendorId: seller.vendorId, vendorOwnerUserId: seller.ownerUserId,
      settlementPolicyRef: seller.settlementPolicyRef ?? null,
      title: v.text(parent.title, 'title', 500), sku: v.text(current.sku, 'sku', 200), quantity: item.quantity, unitAmountMinor: amount,
      priceMode: market.priceMode, feeBasisPoints: seller.merchandiseFeeBasisPoints, categoryIds: categories.map(item => item.id), tags })
  }
  v.money(lines.reduce((sum, line) => sum + line.unitAmountMinor * BigInt(line.quantity), 0n), 'cartTotal')
  // All inventory locks precede any promotion/account lock for both preparation and completion.
  for (const line of lines.slice().sort((a, b) => a.variantId.localeCompare(b.variantId))) {
    const [stock] = await tx.select().from(inventoryItem).where(eq(inventoryItem.variantId, line.variantId)).for('update')
    if (!stock || stock.vendorId !== line.vendorId) throw new PurchaseError('PURCHASE_UNAVAILABLE', 'inventory')
  }
  return { lines, vendors }
}
/** Commitment rechecks eligibility only. It never changes the buyer's accepted prices or terms. */
export async function eligible<S extends PurchaseDbSchema>(tx: PostgresTransaction<S>, deps: PurchaseComposition<S>, source: PurchaseSnapshot, now: Date): Promise<void> {
  const ids = [...new Set(source.lines.map(line => line.vendorId))].sort()
  const sellers = copyVendors(await deps.vendors.lockVendors(tx, ids), ids)
  if (sellers.some(seller => seller.status !== 'approved' || source.lines.some(line => line.vendorId === seller.vendorId && line.vendorOwnerUserId !== seller.ownerUserId))) {
    throw new PurchaseError('PURCHASE_UNAVAILABLE', 'vendor')
  }
  const parents = await tx.select().from(product).where(inArray(product.id, [...new Set(source.lines.map(line => line.productId))])).orderBy(asc(product.id)).for('update')
  const variants = await tx.select().from(variant).where(inArray(variant.id, source.lines.map(line => line.variantId))).orderBy(asc(variant.id)).for('update')
  for (const line of source.lines) {
    const parent = parents.find(item => item.id === line.productId), sku = variants.find(item => item.id === line.variantId)
    if (!parent || !sku || sku.productId !== parent.id || parent.vendorId !== line.vendorId || sku.status !== 'active' || !available(parent, now)) {
      throw new PurchaseError('PURCHASE_UNAVAILABLE', 'variant')
    }
  }
}
