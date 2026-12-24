import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: ['src/index.ts', 'src/schema.ts', 'src/sql.ts', 'src/migrate.ts'],
    neverBundle: ['@openprim/db', '@openprim/util', 'drizzle-orm'],
  }),
)
