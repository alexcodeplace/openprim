import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: [
      'src/index.ts',
      'src/i18n.ts',
      'src/variants.ts',
    ],
    neverBundle: [
      '@openprim/db',
      '@openprim/i18n-content',
      'drizzle-orm',
    ],
  }),
)
