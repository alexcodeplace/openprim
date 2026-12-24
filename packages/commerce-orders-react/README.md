# @openprim/commerce-orders-react

React hooks for order lists and order pages.

More on the package page: [openprim.net/packages/commerce-orders-react](https://openprim.net/packages/commerce-orders-react)

```sh
npm install @openprim/commerce-orders-react @openprim/util react react-dom
```

```tsx
import { useOrder, useOrderList, type OrdersClient } from '@openprim/commerce-orders-react'
import { httpJson } from '@openprim/util/calls/browser'

const api = httpJson('/api/orders')

/** Your routes. For an order that this person does not have they answer `null`. */
const orders: OrdersClient = {
  listOrders: ({ status, cursor } = {}) => api.get('', { query: { status, cursor } }),
  getOrderById: (id) => api.get(`/${encodeURIComponent(id)}`),
}

export function MyOrders() {
  const { items, loading, error, hasMore, loadMore, loadingMore } = useOrderList(orders, { status: 'paid' })
  if (loading) return <p>Loading</p>
  return (
    <>
      {error && <p role="alert">{error.message}</p>}
      <ul>
        {items.map((order) => (
          <li key={order.id}>
            {order.createdAt?.toLocaleDateString()} {order.lines.map((line) => line.title).join(', ')}: {order.status}
          </li>
        ))}
      </ul>
      {hasMore && <button disabled={loadingMore} onClick={() => loadMore()}>Show more</button>}
    </>
  )
}

export function OrderStatus({ id }: { id: string }) {
  const { data: order } = useOrder(orders, id)
  return <p>{order === null ? 'Not found' : order?.status}</p>
}
```

Both take what your server has loaded already: `useOrder(orders, id, { initialData: order })`. Then the order is in the first HTML, and the browser
asks for nothing. `reload()` asks again.

Make the client once, outside your components, as above. If somebody else can sign in without a new page, give the screen the user as its `key`, so that
nobody sees the orders of the one before: `<MyOrders key={user.id} />`.

`createdAt`, `paidAt` and the name and amounts of a line are there when your server runs a version of `@openprim/commerce-orders` that
sends them. `title` is null for orders that were saved without names. `buyerRef` is not there when a seller looks at what they sold.

The routes are yours. Read the buyer from the session there, and send the amounts as text, because JSON has no bigint. The hooks turn them back, and
the dates, too:

```ts
const page = await listOrders(db, user, { status })
const body = JSON.stringify(page, (_key, value) => typeof value === 'bigint' ? value.toString() : value)
return new Response(body, { headers: { 'content-type': 'application/json' } })
```
