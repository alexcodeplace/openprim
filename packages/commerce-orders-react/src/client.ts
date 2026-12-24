import type { BuyerRef, Order, OrderLine, OrderListFilter, StoredOrder, StoredOrderLine } from '@openprim/commerce-orders'

/** A line as your server sends it. Servers that do not send names and amounts yet leave them out. */
export type OrderLineView = OrderLine & Partial<Pick<StoredOrderLine, 'title' | 'paidMinor' | 'taxMinor'>>
/** An order as your server sends it. Servers that do not send the dates yet leave them out. */
export type OrderView = Omit<Order, 'lines' | 'buyerRef'> & Partial<Pick<StoredOrder, 'createdAt' | 'paidAt'>> & {
  lines: OrderLineView[]
  /** Not there for a seller. */
  buyerRef?: BuyerRef
}
/** What a seller gets of an order. */
export type VendorOrderView = Omit<OrderView, 'buyerRef'>

/**
 * How the hooks reach your server. Each call asks one of your routes and returns the parsed JSON as it is: the hooks check it and turn
 * the dates into `Date` and the amounts into bigint. The routes take the buyer from the session, never from the request.
 */
export interface OrdersClient {
  /** What `getOrderById` of `@openprim/commerce-orders` gives, or null when this person has no such order. */
  getOrderById(id: string): Promise<unknown>
  /** What `listOrders` of `@openprim/commerce-orders` gives. */
  listOrders(filter?: OrderListFilter): Promise<unknown>
}
