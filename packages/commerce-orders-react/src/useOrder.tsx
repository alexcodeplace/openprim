import type { OrderView } from './client.js'
import { useOrdersContext } from './OrdersProvider.js'
import { reviveOrder } from './revive.js'
import { useAsyncResource } from './useAsyncResource.js'

export function useOrder(
  id: string,
  seed?: { initialData?: OrderView | null },
): { order: OrderView | null; loading: boolean; error: Error | null; reload: () => void } {
  const { client } = useOrdersContext('useOrder')
  const key = `id:${id}`
  const fetcher = () => client.getOrderById(id).then((order) => order === null ? null : reviveOrder(order))
  const { data, loading, error, reload } = useAsyncResource<OrderView | null>(fetcher, key, seed)
  return { order: data, loading, error, reload }
}
