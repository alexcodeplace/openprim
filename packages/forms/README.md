# @openprim/forms

Define a form, validate it, block spam and store the submissions.

More on the package page: [openprim.net/packages/forms](https://openprim.net/packages/forms)

```sh
npm install @openprim/forms @openprim/db drizzle-orm @electric-sql/pglite
```

```ts
import { defineForm } from '@openprim/forms'
import { issueRenderToken } from '@openprim/forms/antispam'
import { createDbSubmissionStore, formsSchema, pushSchema, recordSubmission } from '@openprim/forms/store'
import { createPgliteClient } from '@openprim/db/postgres/pglite'

const db = createPgliteClient({ schema: formsSchema })
await pushSchema(db) // creates the table, once
const secret = 'replace-with-a-long-random-secret'

const contact = defineForm({
  id: 'contact',
  fields: [
    { name: 'email', type: 'email', label: 'Email', required: true },
    { name: 'message', type: 'textarea', label: 'Message', max: 2000 },
  ],
  antispam: { honeypot: 'website', minFillMs: 2000 },
})
if (!contact.ok) throw new Error(contact.error[0]?.message)

// When you render the form: put this token in a hidden field.
const renderToken = await issueRenderToken(secret, Date.now())

// When the form comes back:
const result = await recordSubmission({
  form: contact.value,
  raw: { email: 'ada@example.com', message: 'Hello' },
  store: createDbSubmissionStore(db),
  antispam: { secret, renderToken, now: Date.now() },
})
if (!result.ok) console.log(result.error) // one entry for each invalid field
```

Only `@openprim/forms/store` needs a database: `npm install drizzle-orm`. The form definitions and `/antispam` work without it.

`pushSchema(db)` creates the table, on Postgres and on Cloudflare D1. With Drizzle Kit, export `formsSchema` from your schema file instead. For migration files, `formsTableSql()` and `formsD1Sql()` give the SQL. The example runs on PGlite, a Postgres that lives inside your process. In production, use another client from `@openprim/db`.

Suspicious submissions, like one sent sooner than `minFillMs` after you rendered the form, are saved with `spam: true`. Lists leave them out unless you ask for them. To add a captcha, pass a `ChallengeAdapter`. Check who's allowed to read submissions before you call the store.
