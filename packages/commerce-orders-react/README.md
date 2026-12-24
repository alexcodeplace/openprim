# @openprim/commerce-orders-react

React hooks for order lists and order pages.

More on the package page: [openprim.net/packages/commerce-orders-react](https://openprim.net/packages/commerce-orders-react)

```sh
npm install @openprim/commerce-orders-react react react-dom
```

```tsx
import { OrdersProvider, useOrderList, type OrdersClient } from '@openprim/commerce-orders-react'

/** Each method calls a route of yours and returns its JSON. The hooks turn it into dates and bigint amounts. */
export const client: OrdersClient = {
  async listOrders(filter) {
    const response = await fetch(`/api/orders?status=${filter?.status ?? ''}`)
    if (!response.ok) throw new Error('Your orders can not be loaded right now.')
    return response.json()
  },
  async getOrderById(id) {
    const response = await fetch(`/api/orders/${encodeURIComponent(id)}`)
    if (!response.ok) throw new Error('This order can not be loaded right now.')
    return response.json() // null when this person has no such order
  },
}

export function MyOrders() {
  return (
    <OrdersProvider client={client}>
      <OrderList />
    </OrdersProvider>
  )
}

function OrderList() {
  const { page, loading, error } = useOrderList({})
  if (loading) return <p>Loading</p>
  if (error) return <p role="alert">{error.message}</p>
  return (
    <ul>
      {page?.items.map((order) => (
        <li key={order.id}>
          {order.createdAt?.toLocaleDateString()} {order.lines.map((line) => line.title).join(', ')}: {order.status}
        </li>
      ))}
    </ul>
  )
}
```

`createdAt`, `paidAt` and the name and amounts of a line are there when your server runs a version of `@openprim/commerce-orders` that
sends them. `title` is null for orders that were saved without names. `buyerRef` is not there when a seller looks at what they sold.

`useOrder(id)` loads one order. The routes are yours. Read the buyer from the session there, and send the amounts as text, because JSON has no
bigint:

```ts
const page = await listOrders(db, user, { status })
const body = JSON.stringify(page, (_key, value) => typeof value === 'bigint' ? value.toString() : value)
return new Response(body, { headers: { 'content-type': 'application/json' } })
```
