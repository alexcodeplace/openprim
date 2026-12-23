import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

const base = tsdownBase({
  entry: ['src/index.ts', 'src/payouts.ts', 'src/morning.ts', 'src/stripe.ts', 'src/holds.ts', 'src/stripe-holds.ts', 'src/saved.ts', 'src/stripe-saved.ts', 'src/subscriptions/index.ts', 'src/store-db/index.ts'],
  neverBundle: ['drizzle-orm', 'stripe'],
})

export default defineConfig({
  ...base,
  // The build copies the types billing uses out of @openprim/db and @openprim/ledger, so installing billing does not install a
  // database. @openprim/db is a dev dependency, and @openprim/ledger an optional peer that would stay an import without this.
  deps: { ...base.deps, dts: { alwaysBundle: ['@openprim/ledger'] } },
})
