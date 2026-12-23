---
"@openprim/affiliate": patch
"@openprim/audit": patch
"@openprim/helpdesk": patch
"@openprim/invoicing": patch
"@openprim/ledger": patch
"@openprim/metering": patch
---

`drizzle-orm` is now marked as a required peer, because the main entry cannot load without it. You do not have to do anything: `@openprim/db`, which this package installs, already required it.
