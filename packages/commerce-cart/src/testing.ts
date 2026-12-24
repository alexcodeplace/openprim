import { mergeCarts } from './merge.js'
import { emptyCart } from './reduce.js'
import type { CartOwner, CartStore } from './store.js'
import type { Cart } from './types.js'

export function createMemoryCartStore(): CartStore {
  const carts = new Map<string, Cart>()
  const keyOf = (owner: CartOwner) => 'userId' in owner ? `user:${owner.userId}` : `guest:${owner.cartId}`

  const store: CartStore = {
    async load(owner) {
      return structuredClone(carts.get(keyOf(owner)) ?? null)
    },
    async update(owner, change) {
      const cart = await store.load(owner) ?? emptyCart('cartId' in owner ? owner.cartId : crypto.randomUUID())
      const next = change(cart)
      carts.set(keyOf(owner), structuredClone(next))
      return next
    },
    async merge(cartId, userId) {
      const guest = await store.load({ cartId }) ?? emptyCart(cartId)
      const merged = await store.update({ userId }, (user) => mergeCarts(user, guest))
      carts.delete(keyOf({ cartId }))
      return merged
    },
  }
  return store
}
