import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: ['src/index.ts', 'src/payouts.ts', 'src/morning.ts', 'src/stripe.ts', 'src/holds.ts', 'src/holds/stripe.ts', 'src/saved.ts', 'src/saved/stripe.ts', 'src/subscriptions/index.ts', 'src/store-db/index.ts'],
    // The build copies createInTurn and the types billing uses out of @openprim/db and @openprim/ledger, which are dev dependencies,
    // so installing billing does not install a database.
    neverBundle: ['drizzle-orm', 'stripe'],
  }),
)