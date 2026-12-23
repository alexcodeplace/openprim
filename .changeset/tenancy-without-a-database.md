---
"@openprim/tenancy": minor
---

Installing `@openprim/tenancy` no longer installs `@openprim/db` and `drizzle-orm`. If you use `/rbac-triad`, `/isolation-fk` or `/isolation-rls`, or your own code imports one of the two, run `npm install drizzle-orm @openprim/db` unless your `package.json` already lists them.
