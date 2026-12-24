import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig({
  ...tsdownBase({
    entry: [
      'src/index.ts',
      'src/rbac-triad.ts',
      'src/rbac-flat.ts',
      'src/isolation-fk.ts',
      'src/isolation-rls.ts',
      'src/store-db/index.ts',
    ],
    // The build copies the types and createInTurn out of @openprim/db, a dev dependency,
    // so installing tenancy does not install a database.
    neverBundle: [
      'drizzle-orm',
      'drizzle-orm/pg-core',
      'drizzle-orm/pglite',
      '@electric-sql/pglite',
    ],
  }),
})
