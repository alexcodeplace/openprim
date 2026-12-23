import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig({
  ...tsdownBase({
    entry: ['src/paypal/index.ts'],
  }),
  outDir: 'dist/paypal',
  clean: false,
})
