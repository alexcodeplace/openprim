import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig({
  ...tsdownBase({
    entry: ['src/paypal/index.ts', 'src/paypal/holds.ts', 'src/paypal/saved.ts', 'src/paypal/subscriptions.ts'],
  }),
  outDir: 'dist/paypal',
  clean: false,
})
