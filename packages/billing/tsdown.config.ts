import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

const base = tsdownBase({
  entry: ['src/index.ts', 'src/payouts.ts', 'src/morning.ts', 'src/stripe.ts', 'src/holds.ts', 'src/holds/stripe.ts', 'src/saved.ts', 'src/saved/stripe.ts', 'src/store-db/index.ts', 'src/subscriptions/index.ts', 'src/subscriptions/stripe.ts'],
  neverBundle: ['drizzle-orm', 'stripe'],
})

export default defineConfig({
  ...base,
  // The build copies createInTurn and the types billing uses out of @openprim/db and @openprim/ledger, so installing billing does not
  // install a database. @openprim/db is a dev dependency, and @openprim/ledger an optional peer that would stay an import without this.
  deps: { ...base.deps, dts: { alwaysBundle: ['@openprim/ledger'] } },
})
