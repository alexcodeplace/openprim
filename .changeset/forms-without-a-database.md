---
"@openprim/forms": minor
---

Installing `@openprim/forms` no longer installs `@openprim/db` and `drizzle-orm`. If you use `/store`, or your own code imports one of the two, run `npm install drizzle-orm @openprim/db` unless your `package.json` already lists them.
