import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: ['src/index.ts', 'src/antispam.ts', 'src/store.ts', 'src/receive.ts', 'src/http.ts'],
    // The build copies the database types and isD1Client out of @openprim/db, a dev dependency,
    // so installing forms does not install a database.
    neverBundle: ['@openprim/util', 'drizzle-orm'],
  }),
)
