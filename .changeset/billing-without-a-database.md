---
"@openprim/billing": minor
---

Installing `@openprim/billing` no longer installs `@openprim/ledger`, `@openprim/db`, `drizzle-orm`, `@openprim/jobs` and `@openprim/tax`. If your own code imports one of them, like `appendEntry` from `@openprim/ledger` in the README, run `npm install @openprim/ledger` (or the one you import) unless your `package.json` already lists it.

The type of your database comes from Drizzle in every entry but `/payouts`, so a TypeScript project needs `drizzle-orm` there: without it the type is `any`, or an error with `skipLibCheck: false`.
