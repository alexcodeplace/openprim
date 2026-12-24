import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: ['src/index.ts'],
    neverBundle: ['react', 'react-dom', '@openprim/affiliate', '@openprim/commerce-marketplace', '@openprim/ledger', '@openprim/util'],
  }),
)
