import { and, asc, eq, inArray } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction, type Querier } from '@openprim/db'
import { getProductById, product, type Product, type ProductInput } from '@openprim/commerce-catalog'
import { replaceProductVariants, type VariantInput } from '@openprim/commerce-catalog/variants'
import { inventoryItem, inventorySchema, isInventoryValidationError, type InventoryItem, type InventorySchema } from '@openprim/commerce-inventory'
import { setOwnedInventory } from '@openprim/commerce-inventory/ownership'
import type { Actor } from '@openprim/util/actor'
import { managesVendors } from './authz.js'
import { VendorNotFoundError, VendorProductNotFoundError } from './errors.js'
import { createVendorProduct, updateVendorProduct } from './product.js'
import { marketplaceDbSchema, vendor, type MarketplaceDbSchema } from './schema.js'
import { UUID_RE, type ProductPatch } from './types.js'
import { copyListingPatch, copyListingProduct, copyListingVariants, VendorListingValidationError } from './listing-input.js'

export { VendorListingValidationError, isVendorListingValidationError } from './listing-input.js'
export const marketplaceListingDbSchema = { ...marketplaceDbSchema, ...inventorySchema }
export type MarketplaceListingDbSchema = MarketplaceDbSchema & InventorySchema
export interface VendorVariantInput extends VariantInput { quantityTotal: number | null }
export interface CreateVendorListingInput {
  product: Omit<ProductInput, 'id' | 'vendorId'>
  variants: readonly VendorVariantInput[]
}
export interface UpdateVendorListingInput { patch: ProductPatch; variants?: readonly VendorVariantInput[] }
export interface VendorListing { product: Product; inventory: InventoryItem[] }

function copyActor(actor: Actor): Actor {
  if (!actor || typeof actor !== 'object' || typeof actor.userId !== 'string') throw new VendorNotFoundError()
  return { ...actor }
}
function productId(value: string): string {
  if (typeof value !== 'string' || !UUID_RE.test(value)) throw new VendorProductNotFoundError()
  return value.toLowerCase()
}
async function ownVendor<S extends MarketplaceListingDbSchema>(q: Querier<S>, actor: Actor, lock = false) {
  if (!actor.userId) throw new VendorNotFoundError()
  const query = q.select().from(vendor).where(eq(vendor.ownerUserId, actor.userId)).limit(1)
  const [row] = await (lock ? query.for('update') : query)
  if (!row) throw new VendorNotFoundError()
  return row
}

async function loadOwnedProduct<S extends MarketplaceListingDbSchema>(
  q: Querier<S>, actor: Actor, id: string, lock = false,
): Promise<Product> {
  let vendorId: string
  if (managesVendors(actor)) {
    const [initial] = await q.select({ vendorId: product.vendorId }).from(product).where(eq(product.id, id)).limit(1)
    if (!initial?.vendorId) throw new VendorProductNotFoundError()
    vendorId = initial.vendorId
    const query = q.select({ id: vendor.id }).from(vendor).where(eq(vendor.id, vendorId)).limit(1)
    const [exists] = await (lock ? query.for('update') : query)
    if (!exists) throw new VendorProductNotFoundError()
  } else vendorId = (await ownVendor(q, actor, lock)).id
  const query = q.select({ id: product.id }).from(product)
    .where(and(eq(product.id, id), eq(product.vendorId, vendorId))).limit(1)
  const [found] = await (lock ? query.for('update') : query)
  if (!found) throw new VendorProductNotFoundError()
  const value = await getProductById(q, id, { audience: 'admin', vendorId })
  if (!value) throw new VendorProductNotFoundError()
  return value
}

async function listingResult<S extends MarketplaceListingDbSchema>(q: Querier<S>, value: Product): Promise<VendorListing> {
  if (!value.vendorId) throw new VendorProductNotFoundError()
  const ids = value.variants.map(item => item.id)
  const inventory = ids.length === 0 ? [] : await q.select({
    variantId: inventoryItem.variantId, vendorId: inventoryItem.vendorId,
    quantityTotal: inventoryItem.quantityTotal, quantitySold: inventoryItem.quantitySold,
  }).from(inventoryItem).where(and(inArray(inventoryItem.variantId, ids), eq(inventoryItem.vendorId, value.vendorId)))
    .orderBy(asc(inventoryItem.variantId))
  return { product: value, inventory }
}
function assertPublication(value: Product): void {
  if (value.status === 'active' && !value.variants.some(item => item.status === 'active' && item.prices.length > 0)) {
    throw new VendorListingValidationError('variants')
  }
}
async function replaceListingVariants<S extends MarketplaceListingDbSchema>(
  tx: PostgresTransaction<S>, value: Product, inputs: readonly VendorVariantInput[],
): Promise<Product> {
  if (!value.vendorId) throw new VendorProductNotFoundError()
  const variants = await replaceProductVariants(tx, { productId: value.id, variants: inputs })
  const supplied = new Map(inputs.map(input => [input.sku, input.quantityTotal]))
  const updates = variants.filter(item => supplied.has(item.sku)).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  for (const item of updates) {
    const quantityTotal = supplied.get(item.sku)
    if (quantityTotal === undefined) throw new VendorListingValidationError('quantityTotal')
    try { await setOwnedInventory(tx, { variantId: item.id, vendorId: value.vendorId, quantityTotal }) }
    catch (error) {
      if (isInventoryValidationError(error) && error.field === 'vendorId') throw new VendorListingValidationError('inventory.vendorId')
      throw error
    }
  }
  return { ...value, variants }
}

/** Seller-owned atomic creation; no arbitrary client identity or private stock engine. */
export async function createVendorListing<S extends MarketplaceListingDbSchema>(
  tx: PostgresTransaction<S>, actor: Actor, input: CreateVendorListingInput,
): Promise<VendorListing> {
  getTransactionIdentity(tx)
  const owner = copyActor(actor)
  if (!input || typeof input !== 'object') throw new VendorListingValidationError('input')
  const productInput = copyListingProduct(input.product)
  const inputs = copyListingVariants(input.variants)
  return tx.transaction(async scoped => {
    await ownVendor(scoped, owner, true)
    const created = await createVendorProduct(scoped, owner, productInput)
    const saved = await replaceListingVariants(scoped, created, inputs)
    assertPublication(saved)
    return listingResult(scoped, saved)
  })
}

/** An omitted variants property preserves stock; a supplied array is a complete snapshot. */
export async function updateVendorListing<S extends MarketplaceListingDbSchema>(
  tx: PostgresTransaction<S>, actor: Actor, id: string, input: UpdateVendorListingInput,
): Promise<VendorListing> {
  getTransactionIdentity(tx)
  const owner = copyActor(actor), key = productId(id)
  if (!input || typeof input !== 'object') throw new VendorListingValidationError('input')
  const patch = copyListingPatch(input.patch)
  const inputs = input.variants === undefined ? undefined : copyListingVariants(input.variants)
  return tx.transaction(async scoped => {
    const current = await loadOwnedProduct(scoped, owner, key, true)
    copyListingProduct({ ...current, ...patch })
    let saved = await updateVendorProduct(scoped, owner, key, patch)
    if (inputs !== undefined) saved = await replaceListingVariants(scoped, saved, inputs)
    assertPublication(saved)
    return listingResult(scoped, saved)
  })
}

/** Historical seller read: retains archived variants but returns only that seller's stock. */
export async function getVendorListing<S extends MarketplaceListingDbSchema>(
  q: Querier<S>, actor: Actor, id: string,
): Promise<VendorListing> {
  const owner = copyActor(actor), key = productId(id)
  return listingResult(q, await loadOwnedProduct(q, owner, key))
}
