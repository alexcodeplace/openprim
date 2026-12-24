# Commerce cart React bindings

More on the package page: [openprim.net/packages/commerce-cart-react](https://openprim.net/packages/commerce-cart-react)

```sh
npm install @openprim/commerce-cart-react react react-dom
```

A cart for your pages. It shows a change at once and takes it back when your server refuses it.

```tsx
import { CartProvider, reviveCart, useCart, useCartActions, type CartClient } from '@openprim/commerce-cart-react'

const send = async (method: string, body?: unknown) => {
  const response = await fetch('/api/cart', { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })
  if (!response.ok) throw new Error('The cart could not be saved')
  return response.json()
}
const client: CartClient = {
  getCart: async () => {
    const cart = await send('GET')
    return cart && reviveCart(cart) // null for a new visitor
  },
  apply: async (request) => reviveCart(await send('POST', request)),
  merge: async (guestCartId) => reviveCart(await send('PUT', { guestCartId })),
}

function Cart() {
  const { cart, itemCount } = useCart()
  const { setQty, removeLine, pending } = useCartActions()
  return (
    <ul aria-busy={pending}>
      {cart?.lines.map((line) => (
        <li key={line.variantId}>
          {line.qty} <button onClick={() => setQty(line.variantId, line.qty + 1)}>One more</button>
          <button onClick={() => removeLine(line.variantId)}>Remove</button>
        </li>
      ))}
      <li>{itemCount} products</li>
    </ul>
  )
}

export const Page = () => <CartProvider client={client}><Cart /></CartProvider>
```

- `addLine({ variantId, qty })` sends no price. Your route finds the price and the seller, as in the
  [README of commerce-cart](https://openprim.net/packages/commerce-cart).
- Send amounts as text, because JSON has no bigint: `JSON.stringify(cart, (_key, value) => typeof value === 'bigint' ? String(value) : value)`.
  `reviveCart` reads them back.
- A write that fails throws, and `useCartActions().error` has the error too.
- Pass `initialCart` when your server knows the cart already. Then the page doesn't ask for it.
