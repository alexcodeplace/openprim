import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig({
  ...tsdownBase({
    entry: [
      'src/index.ts',
      'src/rbac-triad.ts',
      'src/isolation-fk.ts',
      'src/isolation-rls.ts',
      'src/store-db/index.ts',
      'src/members.ts',
      'src/invitations/index.ts',
    ],
    // The build copies the types and a few small functions out of @openprim/db and @openprim/util, which are dev dependencies,
    // so installing tenancy installs neither a database nor another package.
    neverBundle: [
      'drizzle-orm',
      'drizzle-orm/pg-core',
      'drizzle-orm/pglite',
      '@electric-sql/pglite',
    ],
  }),
})
