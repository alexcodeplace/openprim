---
"@openprim/content": minor
---

Site settings work on D1. `pushSchema(db)` from `@openprim/content/settings` creates the table on both databases, and `settingsD1Sql()` gives the statement for a migration file.

| Before | After |
|---|---|
| `settingsTableSql(table)`, `createDbSettingsStore(db, { table })` | `settingsTableSql()`, `createDbSettingsStore(db)`. The table is always `settings_kv`, as it was in every query |
