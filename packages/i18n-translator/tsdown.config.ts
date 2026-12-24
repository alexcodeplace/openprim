import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: ['src/index.ts'],
    neverBundle: [
      '@openprim/db',
      '@openprim/i18n-content',
      '@openprim/ai',
      'drizzle-orm',
    ],
  }),
)
