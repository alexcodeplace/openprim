import type * as original from '@openprim/commerce-cart'
import { expectTypeOf, it } from 'vitest'
import type { Cart } from './cart.js'

// `pnpm typecheck` fails here when the two differ.
it('takes the cart of @openprim/commerce-cart as it is', () => {
  expectTypeOf<Cart>().toEqualTypeOf<original.Cart>()
})
