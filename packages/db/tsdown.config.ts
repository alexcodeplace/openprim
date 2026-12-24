import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: [
      'src/index.ts',
      'src/health.ts',
      'src/locking.ts',
      'src/one-write.ts',
      'src/rate-limit.ts',
      'src/set-based.ts',
      'src/testing.ts',
      'src/postgres/neon.ts',
      'src/postgres/neon-serverless.ts',
      'src/postgres/postgres-js.ts',
      'src/postgres/pglite.ts',
      'src/postgres/node-pg.ts',
      'src/sqlite/d1.ts',
    ],
    neverBundle: [
      '@openprim/util',
      '@openprim/util/crypto',
      '@openprim/util/health',
      '@openprim/util/rate-limit',
      'drizzle-orm',
      'drizzle-orm/pg-core',
      'drizzle-orm/neon-http',
      'drizzle-orm/neon-serverless',
      'drizzle-orm/postgres-js',
      'drizzle-orm/pglite',
      'drizzle-orm/node-postgres',
      'pg',
      'drizzle-orm/d1',
      '@neondatabase/serverless',
      'postgres',
      '@electric-sql/pglite',
    ],
  }),
)
