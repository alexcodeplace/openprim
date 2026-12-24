import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: [
      'src/index.ts',
      'src/returns.ts',
      'src/finance.ts',
      'src/contract.ts',
    ],
    neverBundle: [
      '@openprim/db',
      '@openprim/billing',
      '@openprim/ledger',
      '@openprim/tax',
      'drizzle-orm',
      '@openprim/util',
    ],
  }),
)
