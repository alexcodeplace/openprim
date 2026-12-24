import type { OrderListFilter } from '@openprim/commerce-orders'
import { useList, useLoad, type List, type Loaded, type LoadOptions, type Page } from '@openprim/util/react'
import type { OrdersClient, OrderView } from './client.js'
import { reviveOrder, reviveOrderPage } from './revive.js'

/** One order. `data` is `null` when this person has no such order. */
export function useOrder(client: OrdersClient, id: string, options?: LoadOptions<OrderView | null>): Loaded<OrderView | null> {
  return useLoad(
    async () => {
      const order = await client.getOrderById(id)
      return order === null ? null : reviveOrder(order)
    },
    [id],
    { ...options, client },
  )
}

/** Orders, page by page. Another `filter` starts again with the first page. */
export function useOrderList(client: OrdersClient, filter: OrderListFilter = {}, options?: LoadOptions<Page<OrderView>>): List<OrderView> {
  return useList(async ({ cursor }) => reviveOrderPage(await client.listOrders(cursor ? { ...filter, cursor } : filter)), [JSON.stringify(filter)], { ...options, client })
}
