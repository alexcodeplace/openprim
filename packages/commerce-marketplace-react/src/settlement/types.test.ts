import type { AccountBalance } from '@openprim/ledger/accounts'
import { expectTypeOf, it } from 'vitest'
import type { VendorBalance } from './types.js'

// `pnpm typecheck` fails here when the two differ.
it('has the balance that @openprim/ledger answers with', () => {
  expectTypeOf<VendorBalance>().toEqualTypeOf<AccountBalance>()
})
