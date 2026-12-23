import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: ['src/index.ts', 'src/payouts.ts', 'src/morning.ts', 'src/stripe.ts', 'src/holds.ts', 'src/stripe-holds.ts', 'src/saved.ts', 'src/stripe-saved.ts', 'src/subscriptions/index.ts', 'src/store-db/index.ts'],
    // The build copies the types billing uses out of @openprim/db and @openprim/ledger, which are dev dependencies,
    // so installing billing does not install a database.
    neverBundle: ['drizzle-orm', 'stripe'],
  }),
)
