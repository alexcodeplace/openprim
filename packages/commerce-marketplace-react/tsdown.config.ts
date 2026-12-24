import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: [
      'src/index.tsx',
      'src/settlement.ts',
      'src/purchase.ts',
    ],
    neverBundle: [
      'react',
      'react-dom',
      '@openprim/commerce-marketplace',
      '@openprim/commerce-catalog',
      '@openprim/commerce-orders',
      '@openprim/commerce-orders-react',
      '@openprim/commerce-catalog-react',
      '@openprim/ledger',
      '@openprim/util',
    ],
  }),
)
