# @openprim/comments

A comment system in your own database, for posts, products or any other record. Visitors can answer each other, and a new comment waits until you publish it.

More on the package page: [openprim.net/packages/comments](https://openprim.net/packages/comments)

```sh
npm install @openprim/comments @openprim/db drizzle-orm @electric-sql/pglite
```

```ts
import { commentsSchema, list, post, pushSchema, setStatus, type Sanitize } from '@openprim/comments'
import { pglite } from '@openprim/db/pglite'

declare const sanitize: Sanitize // your HTML sanitizer: (text: string) => string

const db = pglite(commentsSchema)
await pushSchema(db) // creates the table, once
const target = { type: 'post', id: '42' } // any record of yours

const user = { userId: 'ann', capabilities: [] } // `auth.require` gives you this
const comment = await post(db, user, { target, body: 'Nice table!' }, { sanitize })
await post(db, null, { target, body: 'Is it oak?', parentId: comment.id, guest: { name: 'Bob', email: 'bob@example.com' } }, { sanitize })

const editor = { userId: 'eve', capabilities: ['comments.moderate'] }
const waiting = await list(db, editor, {}) // what waits for review, on all records
await setStatus(db, editor, comment.id, 'published')

const { items, nextCursor, total } = await list(db, null, { target, withTotal: true }) // null is a visitor
```

A new comment waits as `pending` until a moderator publishes it. Its author can `edit` and `remove` it, and an edited one waits again. A comment that has answers keeps its place when it is removed, without its text and without the name and address of a guest. Only moderators see the email address of a guest. Show `bodyHtml`, which went through your `sanitize`.

The example runs on PGlite, a Postgres that lives inside your process. In production, use another client from `@openprim/db`: a Postgres one, or `d1` for Cloudflare D1. For migration files, `commentsTableSql()` and `commentsD1Sql()` give the SQL.

## Calls

| Call | What it does |
| --- | --- |
| `list(db, actor, { target, status, order, limit, cursor, withTotal })` | The published comments of a record. Moderators can ask for every status, and leave out `target` |
| `getById(db, actor, id)` | One comment, or `null` |
| `count(db, target)`, `countCommentsByTargets(db, actor, targets, { scope })` | For "12 comments", for one record or for a list of up to 100. Find each result with `commentAggregateKey(target)` |
| `post(db, actor, input, { sanitize })`, `edit(db, actor, id, body, { sanitize })` | Give back the comment |
| `setStatus(db, actor, id, status)`, `removeTarget(db, actor, target)` | For moderators. Call the second one when you delete a record |
| `remove(db, actor, id)` | For the author and moderators |

To sort records by their comments, join `buildCommentAggregateSubquery(targetType, actor, { scope })` to your own query.

Every call takes `scope`, a condition of yours over the comments table that limits what it reads and changes, for example to one tenant. A new comment is not checked by it, so check its record yourself.

Every call that writes takes `onChange`. It hears what happened, and returns the queries that must be saved together with it. Only return queries in it, because D1 asks again when somebody else was faster:

```ts
await setStatus(db, editor, comment.id, 'spam', {
  onChange: ({ action, id, userId }) => [sql`INSERT INTO audit (action, record, who) VALUES (${action}, ${id}, ${userId})`],
})
```

## The route and the browser

One route is the whole server side, for visitors and for moderators, in Astro, Hono or a Worker:

```ts
import { handleComments } from '@openprim/comments/http'
import { limitVisitors } from '@openprim/util/rate-limit'

export const ALL = ({ request }: { request: Request }) =>
  handleComments(request, {
    db,
    origin: 'https://app.example.com',
    actor: (answer) => auth.getSession(request, answer), // null for a visitor
    sanitize,
    mayRead: ({ type, id }, actor) => type === 'post' && canSeePost(id, actor),
    visitorLimit: limitVisitors(env.VISITOR_LIMITER, (request) => request.headers.get('cf-connecting-ip')),
  })
```

```ts
import { httpComments } from '@openprim/comments/browser' // no React, and nothing of the server

const comments = httpComments('/api/comments')
const { items, nextCursor } = await comments.list({ target: { type: 'post', id: '42' } })
await comments.post({ target: { type: 'post', id: '42' }, body: 'Nice table!', guest: { name: 'Bob' } })
```

- `mayRead` says whether this person may see the record. Nobody lists or posts comments on one that is hidden, or that is not there.
- `edit`, `setStatus` and `remove` are for people who are signed in, and ask for the same rights as the calls above.
- It takes `moderator`, `scope` and `onChange` as the calls above do, and `texts` for your words for errors, by their code.

## Let a model or your own rules decide

A moderator says what should happen to a comment: `published`, `pending` or `spam`.

```ts
const moderator = { classify: async ({ body }) => ({ status: body.includes('http') ? 'pending' : 'published' }) }

await post(db, null, input, { sanitize, moderator })
await moderate(db, editor, comment.id, moderator) // for one that is there already
```

It has 10 seconds. When it fails or takes longer, a new comment waits for you, and one that is there stays as it is. When the comment changes while the moderator reads it, `moderate` throws `CommentModerationConflictError`.

`decisionModerator` asks a decision model whether a text is spam. The evaluation adapters of [`@openprim/ai`](https://www.npmjs.com/package/@openprim/ai) fit, when you install that package. An object of your own with the same `evaluate` fits, too.

```ts
import { decisionModerator } from '@openprim/comments/moderation/decision'

const moderator = decisionModerator(adapter, {
  model: 'your-model-id',
  question: { type: 'boolean', instructions: 'Is this comment advertising or spam?' },
  redactBody: (body) => withoutNamesAndAddresses(body),
  threshold: 0.8,
  timeoutMs: 5000,
})
```

The model gets nothing but what `redactBody` returns. When that still holds the name, the address or the id of the author, or the id of the record, nothing is sent. From `threshold` on it counts as spam, 0.5 when you leave it out. Try it with your own comments first: how sure a model is means something else for every model.
