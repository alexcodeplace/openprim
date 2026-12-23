---
"@openprim/notifications": minor
---

Installing `@openprim/notifications` no longer installs `@openprim/db` and `drizzle-orm`. If you use `/inbox`, or your own code imports one of the two, run `npm install drizzle-orm @openprim/db` unless your `package.json` already lists them.
