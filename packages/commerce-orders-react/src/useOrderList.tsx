import type { OrderListFilter, Page } from '@openprim/commerce-orders'
import type { OrderView } from './client.js'
import { useOrdersContext } from './OrdersProvider.js'
import { reviveOrderPage } from './revive.js'
import { useAsyncResource } from './useAsyncResource.js'

export function useOrderList(
  filter: OrderListFilter,
  seed?: { initialData?: Page<OrderView> },
): { page: Page<OrderView> | null; loading: boolean; error: Error | null; reload: () => void } {
  const { client } = useOrdersContext('useOrderList')
  // Value-based over the WHOLE filter (JSON.stringify) — distinct values → distinct key →
  // correct refetch; identical values → identical key → no spurious fetch. NEVER key on the
  // object reference, NEVER a hand-listed subset (the subset-key staleness bug).
  const key = `list:${JSON.stringify(filter)}`
  const fetcher = () => client.listOrders(filter).then(reviveOrderPage)
  const { data, loading, error, reload } = useAsyncResource<Page<OrderView>>(fetcher, key, seed)
  return { page: data, loading, error, reload }
}
