# @openprim/helpdesk

Helpdesk conversations with status history, attachments and response deadlines.

More on the package page: [openprim.net/packages/helpdesk](https://openprim.net/packages/helpdesk)

```sh
npm install @openprim/helpdesk @openprim/db drizzle-orm @electric-sql/pglite
```

```ts
import { appendTransition, computeDue, helpdeskSchema, isValidTransition, postMessage, pushSchema } from '@openprim/helpdesk'
import { createPgliteClient } from '@openprim/db/postgres/pglite'

const db = createPgliteClient({ schema: helpdeskSchema })
await pushSchema(db) // creates the tables, once
const ticket = { parentType: 'ticket', parentId: 'ticket-42' } // a record in your own table

await postMessage(db, ticket, { authorType: 'customer', body: 'The invoice is missing.' })

const flow = { open: ['waiting', 'closed'], waiting: ['open', 'closed'] }
if (isValidTransition(flow, 'open', 'waiting')) {
  await appendTransition(db, ticket, { fromStatus: 'open', toStatus: 'waiting', actorId: 'agent-1' })
}

const dueAt = computeDue({ scopeKey: 'default', target: 'first-reply', dueMinutes: 240 }, new Date())
```

With Drizzle Kit, export the tables from your schema file instead of calling `pushSchema`. The example runs on PGlite, a Postgres that lives inside your process. In production, use another client from `@openprim/db`.

Keep the ticket in your own table, and update its status there when you call `appendTransition`. Check who's asking before you call any of these functions.
