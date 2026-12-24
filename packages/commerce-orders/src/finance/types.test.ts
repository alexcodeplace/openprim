import type { TaxRateEvidence } from '@openprim/tax/line-pricing'
import { expectTypeOf, it } from 'vitest'
import type { OrderTaxRate } from './types.js'

// `pnpm typecheck` fails here when the two differ.
it('takes the rate that @openprim/tax calculated with', () => {
  expectTypeOf<OrderTaxRate>().toEqualTypeOf<TaxRateEvidence>()
})
