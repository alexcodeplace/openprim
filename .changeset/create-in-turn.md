---
"@openprim/db": minor
---

`createInTurn` from `@openprim/db/locking` runs a `CREATE … IF NOT EXISTS` on Postgres so that several servers can start at the same moment:

```ts
await db.execute(createInTurn('CREATE TABLE IF NOT EXISTS visits (id text PRIMARY KEY)'))
```
