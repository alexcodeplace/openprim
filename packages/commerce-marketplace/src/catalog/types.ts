import type { Product, PriceMode, ProductKind } from '@openprim/commerce-catalog'
export interface MarketplaceCatalogMarket { currency: string; priceMode: PriceMode }
export interface MarketplaceCatalogItem { product: Product; seller: { id: string; name: string } }
export interface MarketplaceCatalogInput extends MarketplaceCatalogMarket {
  limit: number
  cursor?: string | null
  vendorId?: string
  query?: string
  kind?: ProductKind
}
export interface MarketplaceCatalogPage { items: MarketplaceCatalogItem[]; nextCursor: string | null }
export interface MarketplaceCatalogProductInput extends MarketplaceCatalogMarket { productId: string }
