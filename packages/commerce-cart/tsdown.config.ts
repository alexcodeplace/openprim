import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: ['src/index.ts', 'src/testing.ts', 'src/store-db/index.ts'],
    neverBundle: ['@openprim/db', 'drizzle-orm'],
  }),
)
