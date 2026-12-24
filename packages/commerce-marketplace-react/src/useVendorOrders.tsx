import type { OrderListFilter, Page } from '@openprim/commerce-orders'
import { reviveOrderPage, type VendorOrderView } from '@openprim/commerce-orders-react'
import { useMarketplaceContext } from './MarketplaceProvider.js'
import { useAsyncResource } from './useAsyncResource.js'

export function useVendorOrders(
  filter?: OrderListFilter,
  seed?: { initialData?: Page<VendorOrderView> },
): {
  page: Page<VendorOrderView> | null
  loading: boolean
  error: Error | null
  reload: () => void
} {
  const { client } = useMarketplaceContext('useVendorOrders')
  const key = `list:${JSON.stringify(filter ?? {})}`
  const fetcher = async () => reviveOrderPage(await client.getVendorOrders(filter))
  const { data, loading, error, reload } = useAsyncResource<Page<VendorOrderView>>(fetcher, key, seed)
  return { page: data, loading, error, reload }
}
