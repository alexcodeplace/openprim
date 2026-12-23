import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: ['src/index.ts', 'src/antispam.ts', 'src/store.ts'],
    // The build copies the Querier type out of @openprim/db, a dev dependency,
    // so installing forms does not install a database.
    neverBundle: ['@openprim/util', 'drizzle-orm'],
  }),
)
