import type { ProductInput } from '@openprim/commerce-catalog'
import { prepareVariantInputs } from '@openprim/commerce-catalog/variants'
import type { VendorVariantInput } from './listings.js'
import type { ProductPatch } from './types.js'

export class VendorListingValidationError extends Error {
  get publicError() { return { code: 'VENDOR_LISTING_VALIDATION', status: 422 } }
  override readonly name = 'VendorListingValidationError'
  readonly code = 'VENDOR_LISTING_VALIDATION' as const
  readonly httpStatus = 422 as const
  constructor(readonly field: string) { super(`invalid vendor listing: ${field}`) }
}
export function isVendorListingValidationError(error: unknown): error is VendorListingValidationError {
  return typeof error === 'object' && error !== null
    && 'name' in error && error.name === 'VendorListingValidationError'
    && 'code' in error && error.code === 'VENDOR_LISTING_VALIDATION'
    && 'field' in error && typeof error.field === 'string'
    && 'httpStatus' in error && error.httpStatus === 422
}

const encoder = new TextEncoder()
const invalidText = /[\u0000\uD800-\uDFFF]/u
function text(value: unknown, field: string, max: number, nonempty = false): string {
  if (typeof value !== 'string' || value.length > max || invalidText.test(value)
    || (nonempty && !value.trim())) throw new VendorListingValidationError(field)
  return value
}
function date(value: Date | null | undefined, field: string): Date | null | undefined {
  if (value == null) return value
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) throw new VendorListingValidationError(field)
  return new Date(value.getTime())
}

/** Whitelist and copy only mutable product fields before the first awaited lock. */
export function copyListingPatch(input: ProductPatch): ProductPatch {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new VendorListingValidationError('product')
  const result: ProductPatch = {}
  if (input.slug !== undefined) {
    result.slug = text(input.slug, 'slug', 200, true)
    if (!/^[a-z0-9-]+$/.test(result.slug)) throw new VendorListingValidationError('slug')
  }
  if (input.title !== undefined) result.title = text(input.title, 'title', 500, true)
  if (input.description !== undefined) {
    result.description = text(input.description, 'description', 65_536)
    if (encoder.encode(result.description).byteLength > 65_536) throw new VendorListingValidationError('description')
  }
  if (input.status !== undefined) {
    if (input.status !== 'active' && input.status !== 'draft' && input.status !== 'archived') throw new VendorListingValidationError('status')
    result.status = input.status
  }
  if (input.media !== undefined) {
    if (!Array.isArray(input.media) || input.media.length > 32) throw new VendorListingValidationError('media')
    result.media = Array.from(input.media, value => {
      if (!value || typeof value !== 'object') throw new VendorListingValidationError('media')
      const key = text(value.key, 'media.key', 1024, true)
      if (/^https?:\/\//i.test(key)) throw new VendorListingValidationError('media.key')
      const alt = value.alt === undefined ? undefined : text(value.alt, 'media.alt', 1024)
      return { key, ...(alt === undefined ? {} : { alt }) }
    })
  }
  if (input.tags !== undefined) {
    if (!Array.isArray(input.tags) || input.tags.length > 64) throw new VendorListingValidationError('tags')
    result.tags = Array.from(input.tags, value => {
      const tag = text(value, 'tags', 128, true)
      if (tag !== tag.trim()) throw new VendorListingValidationError('tags')
      return tag
    })
  }
  if (input.availableFrom !== undefined) result.availableFrom = date(input.availableFrom, 'availableFrom')
  if (input.availableUntil !== undefined) result.availableUntil = date(input.availableUntil, 'availableUntil')
  return result
}

export function copyListingProduct(input: Omit<ProductInput, 'id' | 'vendorId'>): Omit<ProductInput, 'id' | 'vendorId'> {
  const patch = copyListingPatch(input)
  if (input.kind !== 'physical' && input.kind !== 'digital' && input.kind !== 'voucher') throw new VendorListingValidationError('kind')
  if (patch.slug === undefined) throw new VendorListingValidationError('slug')
  if (patch.title === undefined) throw new VendorListingValidationError('title')
  const result = { ...patch, kind: input.kind, slug: patch.slug, title: patch.title }
  assertListingWindow(result)
  return result
}
export function assertListingWindow(value: Pick<ProductInput, 'availableFrom' | 'availableUntil'>): void {
  if (value.availableFrom && value.availableUntil && value.availableUntil <= value.availableFrom) {
    throw new VendorListingValidationError('availability')
  }
}
export function copyListingVariants(input: readonly VendorVariantInput[]): VendorVariantInput[] {
  const prepared = prepareVariantInputs(input)
  return prepared.map((value, index) => {
    const quantityTotal = input[index]?.quantityTotal
    if (quantityTotal !== null && (typeof quantityTotal !== 'number' || !Number.isSafeInteger(quantityTotal)
      || quantityTotal < 0 || quantityTotal > 2_147_483_647)) throw new VendorListingValidationError('quantityTotal')
    return { ...value, quantityTotal }
  })
}
