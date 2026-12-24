# @openprim/audit

An audit trail in your own database: who did what, to which record, and when. Save an entry in the same transaction as the change, and read the log of each customer page by page.

More on the package page: [openprim.net/packages/audit](https://openprim.net/packages/audit)

```sh
npm install @openprim/audit @openprim/db drizzle-orm @electric-sql/pglite
```

```ts
import { auditSchema, listAudit, logAudit, pushSchema } from '@openprim/audit'
import { pglite } from '@openprim/db/pglite'

const db = pglite(auditSchema)
await pushSchema(db) // creates the tables, once

const result = await logAudit(db, {
  actorId: 'user-1',
  action: 'post.publish',
  entityType: 'post',
  entityId: 'post-7',
  tenantId: 'acme',
})
if (!result.logged) console.error('audit write failed', result.error)

const { items, nextCursor } = await listAudit(db, { tenantId: 'acme', entityType: 'post' })
```

> **`listAudit` without `tenantId` gives you the entries of all your customers.** Take `tenantId` from the session, and make sure that it is there:
> `undefined` counts as left out. When you want everybody's entries, for your own staff or in an app without customers, say so with
> `listAudit(db, { allTenants: true })`. TypeScript crosses out every call that says neither.

## In your own transaction

`recordAudit` saves the entry together with the change, or neither of them:

```ts
await db.transaction(async (tx) => {
  await tx.update(posts).set({ published: true }).where(eq(posts.id, 'post-7'))
  await recordAudit(tx, { actorId: 'user-1', action: 'post.publish', entityType: 'post', entityId: 'post-7', tenantId: 'acme' })
})
```

It throws when it can't save, and that undoes the transaction. D1 has no transactions, so put the query into the batch of your change:
`db.batch([db.prepare(change), db.prepare(auditStatement(db, event))])`.

With Drizzle Kit, export the tables from your schema file instead of calling `pushSchema`. The example runs on PGlite, a Postgres that lives inside your process. In production, use another client from `@openprim/db`: a Postgres one, or `d1` for Cloudflare D1. For D1 migration files, `auditD1Sql()` gives the statements.

`logAudit` returns `{ logged: false, error }` if the write fails, so you can decide what to do about it. Call it after your transaction, and never inside of it: there, a failed write would undo your change without an error.

[An audit log with Drizzle and Postgres](https://openprim.net/guides/audit-log-drizzle-postgres) saves a change with its entry, and gives each team its own log.
