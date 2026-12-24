import { mergeCarts } from './merge.js'
import { emptyCart } from './reduce.js'
import type { CartOwner, CartStore } from './store.js'
import type { Cart } from './types.js'

export function createMemoryCartStore(): CartStore {
  const carts = new Map<string, Cart>()
  const keyOf = (owner: CartOwner) => 'userId' in owner ? `user:${owner.userId}` : `guest:${owner.cartId}`

  const read = (owner: CartOwner) => structuredClone(carts.get(keyOf(owner)) ?? null)
  /** Nothing waits between reading and saving, so two changes at the same time both count. */
  function save(owner: CartOwner, change: (cart: Cart) => Cart): Cart {
    const id = read(owner)?.id ?? ('userId' in owner ? crypto.randomUUID() : owner.cartId)
    const next = { ...change(read(owner) ?? emptyCart(id)), id }
    carts.set(keyOf(owner), structuredClone(next))
    return next
  }

  return {
    async load(owner) {
      return read(owner)
    },
    async update(owner, change) {
      return save(owner, change)
    },
    async merge(cartId, userId) {
      const guest = read({ cartId }) ?? emptyCart(cartId)
      const merged = save({ userId }, (user) => mergeCarts(user, guest))
      carts.delete(keyOf({ cartId }))
      return merged
    },
  }
}
