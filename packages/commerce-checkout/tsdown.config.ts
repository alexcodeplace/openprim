import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: [
      'src/index.ts',
      'src/paypal/index.ts',
      'src/stripe/index.ts',
      'src/webhook/index.ts',
      'src/testing/index.ts',
    ],
    neverBundle: [
      '@openprim/billing',
      '@openprim/billing/paypal',
      '@openprim/billing/stripe',
      '@openprim/commerce-cart',
      '@openprim/commerce-catalog',
      '@openprim/commerce-fulfillment',
      '@openprim/commerce-orders',
      '@openprim/db',
      '@openprim/tax',
      '@openprim/tax/line-pricing',
      '@openprim/tax/rates-table',
      'drizzle-orm',
      '@cloudflare/workers-types',
      '@openprim/util',
      '@openprim/ledger',
      '@openprim/commerce-promotions',
    ],
  }),
)
