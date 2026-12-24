---
"@openprim/db": minor
"@openprim/affiliate": patch
"@openprim/auth": patch
"@openprim/billing": patch
"@openprim/comments": patch
"@openprim/commerce-fulfillment": patch
"@openprim/commerce-inventory": patch
"@openprim/commerce-marketplace": patch
"@openprim/commerce-orders": patch
"@openprim/commerce-promotions": patch
"@openprim/forms": patch
"@openprim/inventory": patch
"@openprim/invoicing": patch
"@openprim/ledger": patch
"@openprim/metering": patch
"@openprim/notifications": patch
"@openprim/record-store": patch
"@openprim/tenancy": patch
"@openprim/uploads": patch
---

`db.execute(…)` gives a plain list of rows with every client of this package, in a transaction and outside of one. Before, it was a list in a transaction and with postgres-js, and an object with `rows` everywhere else.

| Before | After |
| --- | --- |
| `const { rows } = await db.execute(query)` | `const rows = await db.execute(query)` |
| `(await db.execute(query)).rows[0]` | `(await db.execute(query))[0]` |
| `Array.isArray(result) ? result : result.rows` | `result`. A helper like this still runs until you delete it, but TypeScript no longer knows `result.rows` |
| `(await db.execute(query)).rowCount`, also `rowsAffected`, `affectedRows` or `count` | `(await db.execute(query)).length`, with `RETURNING id` at the end of the query |
| `await db.batch([db.execute(query)])` of the Neon client gives an object with `rows` for it | gives the rows |
| `(await fromDrizzle(db).execute(query)).rows` | `await fromDrizzle(db).execute(query)` |
| `(await withTransactionIdentity(db).execute(query)).rows` | `await withTransactionIdentity(db).execute(query)`. It changes the client that you give it |
| `{ execute(query): PromiseLike<unknown> }` as the `db` of `createFirstAdmin` | `Executes` from `@openprim/db`. Every client of `@openprim/db` fits it |

TypeScript shows the code that has to change, except where a cast hides it. So also search for `as { rows` and `as any` beside `execute`.

- **Update all `@openprim` packages together with this one,** because they now count on it.
- **Give the packages a client of `@openprim/db`, or your own through `fromDrizzle(db)`.** A plain Drizzle client no longer fits, because its `execute` gives what its driver gives.
- Your own Drizzle client stays as it is.
- New types: `Executes` for a function that only runs SQL, `PgliteClient` for what `createPgliteClient` gives, and `PostgresJsClient` for what `createPostgresJsClient` gives. So you can export a function that returns one of these clients.
- A query of Drizzle, such as `db.update(…)` without `returning()`, still gives what the driver gives.
- `db.$client.query(…)` belongs to the driver and still gives `rows`.
