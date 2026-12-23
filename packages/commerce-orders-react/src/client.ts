import type { Order, OrderLine, OrderListFilter, Page, StoredOrder, StoredOrderLine } from '@openprim/commerce-orders'

/** A line as your server sends it. Servers that do not send names and amounts yet leave them out. */
export type OrderLineView = OrderLine & Partial<Pick<StoredOrderLine, 'title' | 'paidMinor' | 'taxMinor'>>
/** An order as your server sends it. Servers that do not send the dates yet leave them out. */
export type OrderView = Omit<Order, 'lines'> & Partial<Pick<StoredOrder, 'createdAt' | 'paidAt'>> & { lines: OrderLineView[] }

/**
 * Injected, DB-free data seam for browser-side order reads (§2).
 * The host wires each method to an API route it owns; the route derives the
 * actor from the authenticated session (NEVER a client-supplied param — §0.3
 * IDOR floor) and calls the core getOrderById/listOrders, then runs the
 * exported reviveOrder/reviveOrderPage helpers (§3) before returning the typed
 * value. The one production transport is HTTP; an in-process core wrapper and a
 * mock are test doubles, not production adapters. `actor`/`db` are bound
 * host-side and never appear here.
 */
export interface OrdersClient {
  /** Typed order detail; null = not found OR caller not entitled (core collapses both → null). */
  getOrderById(id: string): Promise<OrderView | null>
  /** Typed page of orders for the authenticated caller. */
  listOrders(filter?: OrderListFilter): Promise<Page<OrderView>>
}
