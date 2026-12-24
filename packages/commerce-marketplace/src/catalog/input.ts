import type { ProductKind } from '@openprim/commerce-catalog'
import { UUID_RE } from '../types.js'
import type { MarketplaceCatalogInput, MarketplaceCatalogMarket, MarketplaceCatalogProductInput } from './types.js'
import { invalid } from './errors.js'

function record(value: unknown, keys: readonly string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) invalid('input')
  const ownKeys = Reflect.ownKeys(value)
  if (ownKeys.length > keys.length) invalid('input')
  for (const key of ownKeys) {
    if (typeof key !== 'string' || !keys.includes(key)) invalid('input')
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) invalid('input')
  }
}
function uuid(value: unknown, field: string): string {
  if (typeof value !== 'string' || !UUID_RE.test(value)) invalid(field)
  return value.toLowerCase()
}
function market(value: MarketplaceCatalogMarket): MarketplaceCatalogMarket {
  if (typeof value.currency !== 'string' || !/^[A-Z]{3}$/.test(value.currency)) invalid('currency')
  if (value.priceMode !== 'inclusive' && value.priceMode !== 'exclusive') invalid('priceMode')
  return { currency: value.currency, priceMode: value.priceMode }
}
export function listInput(value: MarketplaceCatalogInput): MarketplaceCatalogInput {
  record(value, ['currency', 'priceMode', 'limit', 'cursor', 'vendorId', 'query', 'kind'])
  const scope = market(value)
  if (!Number.isSafeInteger(value.limit) || value.limit < 1 || value.limit > 64) invalid('limit')
  let query: string | undefined, kind: ProductKind | undefined
  if (value.query !== undefined) {
    if (typeof value.query !== 'string' || !value.query || value.query.length > 100 || value.query.trim() !== value.query || /[\x00-\x1f\x7f\ud800-\udfff]/u.test(value.query)) invalid('query')
    query = value.query
  }
  if (value.kind !== undefined) {
    if (!['physical','digital','voucher'].includes(value.kind)) invalid('kind')
    kind = value.kind
  }
  return { ...scope, limit: value.limit,
    ...(value.cursor === undefined || value.cursor === null ? {} : { cursor: uuid(value.cursor, 'cursor') }),
    ...(value.vendorId === undefined ? {} : { vendorId: uuid(value.vendorId, 'vendorId') }),
    ...(query === undefined ? {} : { query }), ...(kind === undefined ? {} : { kind }) }
}
export function productInput(value: MarketplaceCatalogProductInput): MarketplaceCatalogProductInput {
  record(value, ['currency', 'priceMode', 'productId'])
  return { ...market(value), productId: uuid(value.productId, 'productId') }
}
