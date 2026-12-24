import { and, asc, eq, isNull } from 'drizzle-orm'
import type { Querier, PostgresTransaction, TransactionalDatabase } from '@openprim/db'
import { lock } from '@openprim/db/locking'
import { CartValidationError } from '../errors.js'
import { mergeCarts } from '../merge.js'
import { emptyCart, subtotalOf } from '../reduce.js'
import type { CartOwner, CartStore } from '../store.js'
import type { Cart, CartLine } from '../types.js'
import { CartMigrateError, isCartMigrateError, pushSchema } from './migrate.js'
import { cart, cartLine, cartSchema, type CartSchema } from './schema.js'

export { CartMigrateError, isCartMigrateError, pushSchema }
export { cart, cartLine, cartSchema, type CartSchema }

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

function lineFromRow(row: typeof cartLine.$inferSelect): CartLine {
  return {
    lineId: row.id,
    variantId: row.variantId,
    qty: row.qty,
    price: { amount: row.amount, currency: row.currency, priceMode: row.priceMode },
    vendorId: row.vendorId ?? null,
  }
}

/** Always the same, because Postgres gives rows back in any order. New lines have IDs that say when they were added. */
const inOrder = (cart: Cart): Cart => ({ ...cart, lines: [...cart.lines].sort((a, b) => (a.lineId < b.lineId ? -1 : 1)) })

async function loadCart<S extends CartSchema>(tx: Querier<S>, cartId: string): Promise<Cart | null> {
  const [row] = await tx.select().from(cart).where(eq(cart.id, cartId)).limit(1)
  if (!row) return null
  const lines = (await tx.select().from(cartLine).where(eq(cartLine.cartId, cartId))).map(lineFromRow)
  return inOrder({ id: row.id, currency: row.currency, lines, subtotal: subtotalOf(lines) })
}

async function saveCart<S extends CartSchema>(tx: PostgresTransaction<S>, { id, currency, lines }: Cart): Promise<void> {
  const updatedAt = new Date()
  await tx.insert(cart).values({ id, currency, createdAt: updatedAt, updatedAt })
    .onConflictDoUpdate({ target: cart.id, set: { currency, updatedAt } })
  await tx.delete(cartLine).where(eq(cartLine.cartId, id))
  if (lines.length === 0) return
  await tx.insert(cartLine).values(lines.map(({ lineId, variantId, qty, price, vendorId }) => ({
    id: lineId, cartId: id, variantId, qty, amount: price.amount, currency: price.currency, priceMode: price.priceMode, vendorId,
  })))
}

/** By its name, because a cart that is not there yet has no row to lock. */
const lockCart = <S extends CartSchema>(tx: PostgresTransaction<S>, cartId: string) => lock(tx, `@openprim/commerce-cart:cart ${cartId}`)

/** Two sign-ins at once can have left a user two carts, in earlier versions. The older one is theirs. */
async function findCart<S extends CartSchema>(tx: Querier<S>, owner: CartOwner): Promise<string | null> {
  // A cookie can hold anything, and the column takes only a UUID.
  if (!('userId' in owner) && !UUID.test(owner.cartId)) return null
  // The ID in a cookie opens a guest's cart, and never the one of a user.
  const theirs = 'userId' in owner ? eq(cart.userId, owner.userId) : and(eq(cart.id, owner.cartId), isNull(cart.userId))
  const [row] = await tx.select({ id: cart.id }).from(cart).where(theirs).orderBy(asc(cart.createdAt), asc(cart.id)).limit(1)
  return row?.id ?? null
}

async function findOrCreateUserCart<S extends CartSchema>(tx: PostgresTransaction<S>, userId: string): Promise<string> {
  await lock(tx, `@openprim/commerce-cart:user ${userId}`)
  const found = await findCart(tx, { userId })
  if (found) return found
  const now = new Date()
  const [created] = await tx.insert(cart).values({ currency: '', userId, createdAt: now, updatedAt: now }).returning({ id: cart.id })
  return created!.id
}

/** Locks the cart of a guest. */
async function lockGuestCart<S extends CartSchema>(tx: PostgresTransaction<S>, cartId: string): Promise<string> {
  if (!UUID.test(cartId)) throw new CartValidationError('cartId', 'the cart of a guest has a UUID, such as one from crypto.randomUUID()')
  await lockCart(tx, cartId)
  const [row] = await tx.select({ userId: cart.userId }).from(cart).where(eq(cart.id, cartId))
  if (row?.userId) throw new CartValidationError('cartId', 'this cart belongs to a user, so give the guest a new cart ID')
  return cartId
}

/** Keeps carts in your Postgres. Pass your database, or an open transaction to change the cart together with something else. */
export function dbCart<S extends CartSchema>(db: TransactionalDatabase<S> | PostgresTransaction<S>): CartStore {
  return {
    async load(owner) {
      const cartId = await findCart(db, owner)
      return cartId === null ? null : loadCart(db, cartId)
    },

    async update(owner, change) {
      return db.transaction(async (tx) => {
        let cartId: string
        if ('userId' in owner) {
          cartId = await findOrCreateUserCart(tx, owner.userId)
          await lockCart(tx, cartId)
        } else {
          cartId = await lockGuestCart(tx, owner.cartId.toLowerCase())
        }
        // Always the cart that is locked, whatever ID `change` gives back.
        const next = inOrder({ ...change(await loadCart(tx, cartId) ?? emptyCart(cartId)), id: cartId })
        await saveCart(tx, next)
        return next
      })
    },

    async merge(givenCartId, userId) {
      return db.transaction(async (tx) => {
        const guestCartId = givenCartId.toLowerCase()
        const userCartId = await findOrCreateUserCart(tx, userId)
        // A broken cookie holds no cart, and must not stop the sign-in.
        if (!UUID.test(guestCartId)) return (await loadCart(tx, userCartId))!
        for (const id of [guestCartId, userCartId].sort()) await lockCart(tx, id)
        const user = (await loadCart(tx, userCartId))!
        const [given] = await tx.select({ userId: cart.userId }).from(cart).where(eq(cart.id, guestCartId))
        // Somebody who signs in again brings their own cart, or on a shared computer the one of somebody else, which stays theirs.
        if (!given || guestCartId === userCartId || (given.userId !== null && given.userId !== userId)) return user
        const merged = inOrder(mergeCarts(user, (await loadCart(tx, guestCartId))!))
        // First, because the lines keep their IDs.
        await tx.delete(cartLine).where(eq(cartLine.cartId, guestCartId))
        await tx.delete(cart).where(eq(cart.id, guestCartId))
        await saveCart(tx, merged)
        return merged
      })
    },
  }
}
