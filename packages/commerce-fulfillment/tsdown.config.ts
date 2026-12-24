import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: [
      'src/index.ts',
      'src/testing.ts',
      'src/shipping.ts',
    ],
    neverBundle: [
      '@openprim/db',
      '@openprim/commerce-orders',
      'drizzle-orm',
      '@openprim/util',
    ],
  }),
)
