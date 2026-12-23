import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: ['src/index.ts', 'src/querier/index.ts', 'src/d1/index.ts'],
    // The build copies the types and createInTurn out of @openprim/db, a dev dependency,
    // so installing record-store does not install a database.
    neverBundle: [
      '@cloudflare/workers-types',
      'drizzle-orm',
      'drizzle-orm/pg-core',
      'drizzle-orm/pglite',
      '@electric-sql/pglite',
    ],
  }),
)
