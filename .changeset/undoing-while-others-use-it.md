---
"@openprim/fields": patch
---

- Undoing an import of fields refuses with `stale-plan` when a record of another type, a shared block or a kept version uses a group or block version that came with the import. The message names it.
- On D1, undoing also takes back values with filled rows.
- On Postgres, publishing and undoing an import take turns with saving values and changing definitions.
