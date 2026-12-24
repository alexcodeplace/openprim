# @openprim/taxonomy

Categories, tags and other terms for any record: posts, products or customers. Terms can be below each other, and they are saved in your Postgres or Cloudflare D1.

More on the package page: [openprim.net/packages/taxonomy](https://openprim.net/packages/taxonomy)

```sh
npm install @openprim/taxonomy @openprim/db drizzle-orm @electric-sql/pglite
```

```ts
import { countTerms, createTerm, listTerms, pushSchema, setTerms, taxonomySchema, termsOf } from '@openprim/taxonomy'
import { pglite } from '@openprim/db/pglite'

const db = pglite(taxonomySchema)
await pushSchema(db) // creates the tables, once

const editor = { userId: 'user-1', capabilities: ['taxonomy.manage', 'taxonomy.assign'] } // `auth.require` gives you this
const music = await createTerm(db, editor, { taxonomy: 'category', slug: 'music', name: 'Music' })
const jazz = await createTerm(db, editor, { taxonomy: 'category', slug: 'jazz', name: 'Jazz', parentId: music.id })

// A record is a type and an id that you choose
await setTerms(db, editor, { entityType: 'product', entityId: 'record-42', termIds: [jazz.id] })

await listTerms(db, 'category') // Music, then Jazz with `parentId` and `depth: 1`
const terms = await termsOf(db, 'product', ['record-42', 'record-43']) // a Map: Jazz for the first one, and an empty list
const counts = await countTerms(db, { taxonomy: 'category', entityType: 'product' }) // a Map: 0 for Music, 1 for Jazz
```

The example runs on PGlite, a Postgres that lives inside your process. In production, use another client from `@openprim/db`: a Postgres one, or `d1` for Cloudflare D1. For D1 migration files, `taxonomyD1Sql()` gives the statements. With Drizzle Kit, export the tables of `@openprim/taxonomy/schema` from your schema file.

## Change the terms

- `updateTerm` gives a term another name, slug or parent. What is below it moves along.
- `deleteTerm` refuses a term that has others below it. With `children: 'moveUp'` they get its parent.
- `mergeTerm(db, editor, id, intoId)` makes one term of two. The records and children of the first one go to the second one.

A slug is used once at each place, so `music/live` and `art/live` can both be there. A term can be 6 levels below the top. When two people move terms at the same moment, no term ends up below itself.

These calls need the right `taxonomy.manage`. Terms belong to the whole app, so a person with this right can change every term. An app with several customers gives each a database of its own, or checks before the call that the term is theirs, for example with the customer in the name of the taxonomy.

The calls also take `onChange`. It hears about each term that changes, and returns the queries that must be saved together with the change, for example for an audit log. Only return queries in it, because D1 asks again when somebody else was faster:

```ts
import { sql } from 'drizzle-orm'

await updateTerm(db, editor, jazz.id, { name: 'Jazz and blues' }, {
  onChange: ({ action, id, userId }) => [sql`INSERT INTO audit (action, record, who) VALUES (${action}, ${id}, ${userId})`],
})
```

## The terms of your records

`setTerms` needs the right `taxonomy.assign`. Whether this person may change the record is your question, so ask it before. The functions that read ask for no right. When only some people may see the terms of a taxonomy, check that first, too.

`countTerms` takes `among`, a query of the records that count: `among: db.select({ id: products.id }).from(products).where(eq(products.status, 'live'))`.

This package does not know your tables. When you delete a record, delete its assignments in the same write:

```ts
import { writeOnce } from '@openprim/db/one-write'
import { removeAssignments } from '@openprim/taxonomy/sql'

await writeOnce(db, {}, async () => ({
  checks: [],
  writes: [removeAssignments('product', [id]), sql`DELETE FROM products WHERE id = ${id}`],
  result: undefined,
}))
```

## In your own queries and writes

`@openprim/taxonomy/sql` has the parts for a list with a filter, and for a record that is saved together with its terms. They check no rights.

```ts
import { assignedTerms, assignmentWrites, termsLock, termsUnchanged } from '@openprim/taxonomy/sql'

// All products in a category
await db.execute(sql`SELECT * FROM products WHERE EXISTS (
  SELECT 1 FROM ${assignedTerms('product')} AS term WHERE term.record_id = CAST(products.id AS text) AND term.id = ${jazz.id})`)

// A product and its terms in one write, on Postgres ('postgres') or D1 ('sqlite')
await writeOnce(db, { lock: termsLock('category') }, async (reader) => {
  const chosen = (await listTerms(reader, 'category')).filter((term) => termIds.includes(term.id))
  return {
    checks: [termsUnchanged('postgres', chosen)],
    writes: [sql`UPDATE products SET title = ${title} WHERE id = ${id}`, ...assignmentWrites('postgres', 'product', [{ id, termIds: chosen.map((term) => term.id) }])],
    result: chosen,
  }
})
```

## Files with terms

`@openprim/taxonomy/migrate` puts the terms of a file into a database. `readArchiveTerm` checks each one, `planTerms` says what would change and which terms can't be restored, and `termWrites` gives the queries. A term that is here under another id is used as it is, and `idFor` of the plan says which one.
