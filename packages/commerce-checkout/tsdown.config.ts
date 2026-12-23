import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: [
      'src/index.ts',
      'src/purchase.ts',
      'src/paypal/index.ts',
      'src/paypal/purchase.ts',
      'src/stripe/index.ts',
      'src/webhook/index.ts',
      'src/reconcile/index.ts',
      'src/testing/index.ts',
    ],
    neverBundle: [
      '@openprim/billing',
      '@openprim/billing/paypal',
      '@openprim/billing/stripe',
      '@openprim/affiliate',
      '@openprim/commerce-inventory',
      '@openprim/commerce-promotions',
      '@openprim/jobs',
      '@openprim/ledger',
      '@openprim/commerce-cart',
      '@openprim/commerce-catalog',
      '@openprim/commerce-fulfillment',
      '@openprim/commerce-orders',
      '@openprim/db',
      '@openprim/tax',
      '@openprim/tax/rates-table',
      'drizzle-orm',
      '@cloudflare/workers-types',
    ],
  }),
)
