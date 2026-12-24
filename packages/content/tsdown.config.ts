import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: ['src/index.ts', 'src/feed.ts', 'src/settings.ts', 'src/privacy.ts', 'src/migrate.ts', 'src/taxonomy.ts', 'src/schema.ts', 'src/http.ts'],
    neverBundle: ['@openprim/db', '@openprim/util', 'drizzle-orm'],
  }),
)
