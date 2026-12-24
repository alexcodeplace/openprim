import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: ['src/index.ts', 'src/moderation-decision.ts', 'src/http.ts', 'src/browser.ts'],
    neverBundle: ['@openprim/db', '@openprim/util', '@openprim/ai', 'drizzle-orm'],
  }),
)
