# @openprim/record-store

Append-only records you can page through, in memory, Postgres or D1.

More on the package page: [openprim.net/packages/record-store](https://openprim.net/packages/record-store)

```sh
npm install @openprim/record-store
```

```ts
import { makeInMemoryRecordStore } from '@openprim/record-store'

const signups = makeInMemoryRecordStore<{ email: string }>()

await signups.append({ email: 'ada@example.com' })

const { items, nextCursor } = await signups.list({ limit: 20 }) // newest first
if (nextCursor) await signups.list({ limit: 20, cursor: nextCursor })
```

The same interface works over a database:

| Import | What it has |
| --- | --- |
| `@openprim/record-store/querier` | `makeQuerierRecordStore(db)` for PostgreSQL. `pushSchema(db)` creates the table. Needs `npm install drizzle-orm` |
| `@openprim/record-store/d1` | `makeD1RecordStore(d1, table)` for Cloudflare D1 |

Records are saved as JSON, so store dates as text.
