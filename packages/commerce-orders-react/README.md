# @openprim/commerce-orders-react

React hooks for order lists and order pages.

More on the package page: [openprim.net/packages/commerce-orders-react](https://openprim.net/packages/commerce-orders-react)

```sh
npm install @openprim/commerce-orders-react react react-dom
```

```tsx
import { OrdersProvider, reviveOrderPage, useOrderList, type OrdersClient } from '@openprim/commerce-orders-react'

/** One method of your client: call your own route and restore the dates and bigint amounts that JSON cannot carry. */
export const listOrders: OrdersClient['listOrders'] = async (filter) => {
  const response = await fetch(`/api/orders?status=${filter?.status ?? ''}`)
  return reviveOrderPage(await response.json())
}

export function MyOrders({ client }: { client: OrdersClient }) {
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
sends them. `title` is null for orders that were saved without names.

`useOrder(id)` loads one order. You'll write the `OrdersClient` and the routes it calls. Read the buyer from the session in those routes.
