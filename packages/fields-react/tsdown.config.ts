import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: ['src/index.ts'],
    neverBundle: ['@openprim/fields', '@openprim/util', 'react', 'react-dom'],
  }),
)
