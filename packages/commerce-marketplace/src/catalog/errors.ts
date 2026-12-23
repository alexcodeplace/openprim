export type MarketplaceCatalogErrorCode = 'MARKETPLACE_CATALOG_INVALID_INPUT' | 'MARKETPLACE_CATALOG_INTEGRITY'
export class MarketplaceCatalogError extends Error {
  get publicError() { return { code: this.code, status: this.httpStatus } }
  override readonly name = 'MarketplaceCatalogError'
  readonly httpStatus: number
  constructor(readonly code: MarketplaceCatalogErrorCode, readonly field?: string) {
    super(code)
    this.httpStatus = code === 'MARKETPLACE_CATALOG_INVALID_INPUT' ? 422 : 500
  }
}
export function isMarketplaceCatalogError(value: unknown): value is MarketplaceCatalogError {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return row.name === 'MarketplaceCatalogError' && row.message === row.code
    && ((row.code === 'MARKETPLACE_CATALOG_INVALID_INPUT' && row.httpStatus === 422) || (row.code === 'MARKETPLACE_CATALOG_INTEGRITY' && row.httpStatus === 500))
}
export function invalid(field: string): never { throw new MarketplaceCatalogError('MARKETPLACE_CATALOG_INVALID_INPUT', field) }
export function integrity(condition: boolean): asserts condition {
  if (!condition) throw new MarketplaceCatalogError('MARKETPLACE_CATALOG_INTEGRITY')
}
export async function safely<T>(work: () => Promise<T>): Promise<T> {
  try { return await work() } catch (error) {
    if (isMarketplaceCatalogError(error)) throw error
    throw new MarketplaceCatalogError('MARKETPLACE_CATALOG_INTEGRITY')
  }
}
