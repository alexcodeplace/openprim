import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig({
  ...tsdownBase({
    entry: ['src/paypal/index.ts', 'src/paypal/holds.ts'],
    neverBundle: [
      '@openprim/db',
      '@openprim/jobs',
      '@openprim/ledger',
      '@openprim/tax',
    ],
  }),
  outDir: 'dist/paypal',
  clean: false,
})
