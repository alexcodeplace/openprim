import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: [
      'src/index.ts',
      'src/payouts.ts',
      'src/schema.ts',
      'src/fraud/index.ts',
      'src/security/index.ts',
    ],
    neverBundle: [
      'drizzle-orm',
      'react',
      '@openprim/db',
      '@openprim/ledger',
      '@openprim/billing',
      '@openprim/util',
    ],
  }),
)
