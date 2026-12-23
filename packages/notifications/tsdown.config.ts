import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: ['src/index.ts', 'src/email.ts', 'src/webpush.ts', 'src/inbox.ts'],
    // The build copies the Querier type out of @openprim/db, a dev dependency,
    // so installing notifications does not install a database.
    neverBundle: ['@openprim/mail', '@openprim/util', 'drizzle-orm'],
  }),
)
