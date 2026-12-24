import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: [
      'src/index.ts',
      'src/listings.ts',
      'src/fulfillment.ts',
      'src/settlement.ts',
      'src/documents.ts',
      'src/catalog.ts',
      'src/purchase.ts',
      'src/paypal.ts',
      'src/commitments.ts',
      'src/manual.ts',
      'src/programs.ts',
      'src/conversions.ts',
      'src/welcome.ts',
    ],
    neverBundle: [
      '@openprim/commerce-catalog',
      '@openprim/commerce-fulfillment',
      '@openprim/commerce-inventory',
      '@openprim/commerce-orders',
      '@openprim/affiliate',
      '@openprim/ledger',
      '@openprim/billing',
      '@openprim/invoicing',
      '@openprim/tax',
      '@openprim/db',
      'drizzle-orm',
      '@openprim/commerce-promotions',
      '@openprim/jobs',
      '@openprim/util',
    ],
  }),
)
