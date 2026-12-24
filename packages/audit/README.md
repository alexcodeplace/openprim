# @openprim/audit

An audit trail in your own database: who did what, to which record, and when. Save an entry in the same transaction as the change, and read the log of each customer page by page.

More on the package page: [openprim.net/packages/audit](https://openprim.net/packages/audit)

```sh
npm install @openprim/audit @openprim/db drizzle-orm @electric-sql/pglite
```

```ts
import { auditSchema, listAudit, logAudit, pushSchema } from '@openprim/audit'
import { createPgliteClient } from '@openprim/db/postgres/pglite'

const db = createPgliteClient({ schema: auditSchema })
await pushSchema(db) // creates the tables, once

const result = await logAudit(db, {
  actorId: 'user-1',
  action: 'post.publish',
  entityType: 'post',
  entityId: 'post-7',
  tenantId: 'acme',
})
if (!result.logged) console.error('audit write failed', result.error)

const { items, nextCursor } = await listAudit(db, { tenant: 'acme', entityType: 'post' })
```

With Drizzle Kit, export the tables from your schema file instead of calling `pushSchema`. The example runs on PGlite, a Postgres that lives inside your process. In production, use another client from `@openprim/db`: a Postgres one, or `createD1Client` for Cloudflare D1. For D1 migration files, `auditD1Sql()` gives the statements.

`logAudit` returns `{ logged: false, error }` if the write fails, so you can decide what to do about it. Call it after your transaction commits. To save the entry in the same transaction as your change, insert into `auditLog` yourself.
