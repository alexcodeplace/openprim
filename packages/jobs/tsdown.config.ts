import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: [
      'src/index.ts',
      'src/cf-queues.ts',
      'src/db-poll.ts',
      'src/leased-poll.ts',
      'src/outbox.ts',
      'src/do-runner.ts',
      'src/retry.ts',
    ],
    neverBundle: [
      '@openprim/db',
      '@cloudflare/workers-types',
      'drizzle-orm',
      'drizzle-orm/pg-core',
      'drizzle-orm/pglite',
      '@electric-sql/pglite',
      '@standard-schema/spec',
    ],
  }),
)
