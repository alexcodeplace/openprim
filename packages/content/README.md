# @openprim/content

A CMS that runs inside your own app, as npm packages and with your own database: Cloudflare D1 or Postgres. Posts and pages have drafts, scheduling, versions and feeds, and one route in Astro, Hono or a Worker serves the editor of `@openprim/content-react`.

More on the package page: [openprim.net/packages/content](https://openprim.net/packages/content)

```sh
npm install @openprim/content @openprim/db drizzle-orm @electric-sql/pglite
```

```ts
import { contentSchema, createEntry, defineContentType, getEntry, listEntries, publish, pushSchema, registerContentTypes, type Sanitize } from '@openprim/content'
import { pglite } from '@openprim/db/pglite'

declare const sanitize: Sanitize // your HTML sanitizer: (html: string) => string

const db = pglite(contentSchema)
await pushSchema(db)
await registerContentTypes(db, [defineContentType({ key: 'post', name: 'Post', public: true })])

const editor = { userId: 'user-1', capabilities: ['post.create', 'post.read', 'post.editOwn', 'post.publish'] }
const draft = await createEntry(db, editor, { type: 'post', slug: 'hello', title: 'Hello', body: '<p>Hi</p>' }, { sanitize })
await publish(db, editor, draft.id)

const post = await getEntry(db, null, { type: 'post', slug: 'hello' }) // null is a visitor: public entries only
const { items, nextCursor } = await listEntries(db, null, { types: ['post'], limit: 20 })
```

The example runs on PGlite, a Postgres that lives inside your process. In production, use another client from `@openprim/db`. All of this works the same on Cloudflare D1.

`pushSchema` creates the tables and can run on every start. `registerContentTypes` belongs at the start of your app too.

Categories and tags are in the tables of [`@openprim/taxonomy`](https://www.npmjs.com/package/@openprim/taxonomy), which is installed along. `pushSchema` creates those too. When you make the tables yourself, you need both:

| | Content | Categories and tags. These come first |
| --- | --- | --- |
| Drizzle Kit | `export * from '@openprim/content/schema'` | `export { taxonomyTerms, taxonomyAssignments } from '@openprim/taxonomy/schema'` |
| SQL for Postgres | `contentMigrationSql('postgres')` | `taxonomyMigrationSql()` |
| SQL for D1 | `contentMigrationSql('d1')` | `taxonomyD1Sql()` |

## Who may do what

The second argument is who does it: `{ userId, capabilities }`, which `@openprim/auth` gives you for a signed-in user. Nobody has a right until you give it. Each type names its own: `post.create`, `post.editOwn`, `post.editOthers`, `post.publish` and so on. Besides those there are `content.members` (read what is for members), `content.export` and `content.import`. To choose the categories and tags of an entry, somebody needs `manageTerms` of its type, such as `post.manageTerms`, besides the right to edit it. To make or change the categories and tags themselves, they need `taxonomy.manage`.

## Changing an entry

| Call | What it does |
| --- | --- |
| `updateEntry(db, actor, id, patch, { sanitize, version })` | Changes what is in `patch` and keeps the old version. With `version`, the `updatedAt` you showed, it refuses when somebody else saved since |
| `publish`, `unpublish`, `trash`, `restore`, `remove` | `(db, actor, id)` |
| `schedule(db, actor, id, at)` | Publishes later. Call `publishDue(db)` from a job every minute |
| `listRevisions`, `getRevision`, `restoreRevision` | The versions of an entry |
| `createAutosave`, `getAutosave` | What somebody is writing, kept next to the entry until they save it |
| `setEntryPassword`, `openEntry` | An entry that opens with a password. Whoever may edit it can set the first one. To change it or take it away, they need `readProtected` too |

Every change takes `onChange`. It hears what happens, and returns the queries that must be saved together with it. Do nothing else in it: it runs before anything is saved, and on D1 again when somebody else was faster.

```ts
await publish(db, editor, draft.id, {
  onChange: (change) => [sql`INSERT INTO outbox (event) VALUES (${JSON.stringify(change)})`],
})
```

A call that can come twice, from a queue or a double click, takes an `operationId`: the second one changes nothing and gives the same answer.

## An entry with its fields

When your entries have fields or blocks, load and save them in one go. All of it is saved, or nothing. You say what keeps them. [`@openprim/fields`](https://www.npmjs.com/package/@openprim/fields) has `recordFields` for it, and you install that package yourself: `npm install @openprim/fields`.

```ts
import { loadEntry, restoreEntryVersion, saveEntry } from '@openprim/content/fields'
import { recordFields } from '@openprim/fields'

const fields = recordFields({ sanitize, mayLink, codeBlocks }) // once, for every call

const post = await loadEntry(db, editor, id, { fields }) // { entry, fields, blocks, version }, or null
const saved = await saveEntry(db, editor, id, { title: 'New title', fields: { about: { place: 'Rome' } }, blocks }, { version: post.version, sanitize, fields })
await restoreEntryVersion(db, editor, id, revisionId, { version: saved.version, sanitize, fields })
```

- For a new entry, pass `null` as the id. Then there is no `version`.
- `version` stands for the entry, its fields and its blocks. When somebody else saved any of them since, nothing changes and you get a `ContentLifecycleError` with `code: 'stale-version'`.
- A field that you leave out keeps its value, and `null` removes it. `blocks` are always all blocks.
- What it was until now is kept as one version in `listRevisions`, with fields and blocks. `restoreEntryVersion` brings all of it back. For somebody without the right `fields.editReadOnly`, read-only fields keep the value of today, and `kept` in the answer names them, for example `['about.rank']`, and the values whose field is gone or has another type now.
- It asks for the rights of the entry, and for `fields.edit` when there are fields or blocks. Going back to a version also needs `manageTerms`, because a version has the categories and tags.
- When the entry has a password and this person has no `readProtected`, body, fields and blocks come back empty, with `textHidden: true`. They can fill in what is empty: the text, a field, or the blocks. What has something in it already stays as it is, because a field is saved whole and they can't see what they would replace: a change of it is refused with `code: 'text-hidden'` and its place in `field`, for `updateEntry` too. So send only what they filled in, and leave out the rest.
- The same call with the same `operationId` changes nothing the second time. With other fields or blocks it is refused.
- `sanitize` of the call cleans the text of the entry, and `sanitize` of `recordFields` the rich text of fields and blocks. `mayLink`, `media`, `fieldTypes`, `cloneResolver`, `codeBlocks` and `blockPolicy` go to `recordFields`, too. On the call itself, each of these six is a `TypeError`, because it would do nothing there. Run `pushSchema` of both packages.
- To keep values in tables of your own, write an object with the type `EntryParts` and pass it as `fields`. Values and blocks can have any shape. It writes only through the `db` that it gets, so that they are saved together with the entry.

## Categories and tags

[`@openprim/taxonomy`](https://www.npmjs.com/package/@openprim/taxonomy) makes, moves, merges and deletes them, and your products or customers can have them too. The type of an entry says which taxonomies it can use:

```ts
import { createTerm } from '@openprim/taxonomy'

await registerContentTypes(db, [defineContentType({ key: 'post', name: 'Post', public: true, taxonomies: ['topic'] })])
const music = await createTerm(db, manager, { taxonomy: 'topic', slug: 'music', name: 'Music' }) // needs `taxonomy.manage`

await updateEntry(db, editor, draft.id, { termIds: [music.id] }, { sanitize }) // saved together with the entry, and needs `post.manageTerms`
await listEntries(db, null, { taxonomy: [{ taxonomy: 'topic', termIds: [music.id], operator: 'or' }] })
```

A deleted term is gone from its entries. When you go back to a version that had it, the entry comes back without it. In the store, entries are records of the type `content`, for `countTerms` for example. Don't change their terms with `setTerms`: it does not look at the rights of the entry.

## Finding entries

`listEntries` filters by type, status, author, term, date and parent, and `search: 'some words'` finds entries that have all of the words. For a search page with the best match first, run `pushSearch(db)` once and give `createContentSearch()` to [`@openprim/search`](https://www.npmjs.com/package/@openprim/search).

## The content screens

One route is the whole server side of [`@openprim/content-react`](https://www.npmjs.com/package/@openprim/content-react), in Astro, Hono or a Worker:

```ts
import { handleContent } from '@openprim/content/http'

export const ALL = ({ request }: { request: Request }) =>
  handleContent(request, { db, origin: 'https://app.example.com', actor: (answer) => auth.require(request, 'editor', answer), sanitize })
```

`httpContent('/api/admin/content')` speaks to it from the browser. It asks for the same rights as the calls above, and a change that comes from another website is refused. It takes `templates`, `mayAssign`, `mayUseMedia` and `onChange`, too, and `texts` for your words for errors, by their code.

[Add a CMS to an existing Astro project on Cloudflare D1](https://openprim.net/guides/add-cms-to-existing-astro-project-cloudflare-d1) has the tables, this route, the page for the editor and the page for the reader.

## Types that change while the app runs

`registerContentTypes` is enough for the types in your code. When people make types in your admin page, `createContentType` and `createContentStatus` save them. For a change that touches entries, ask first what it would do, then do it:

```ts
const options = { authorization, onChange: (event) => [sql`INSERT INTO audit (what, who) VALUES (${event.kind}, ${event.userId})`] }
const strategies = [{ kind: 'detachTaxonomies', taxonomyKeys: ['tag'] }] as const

const impact = await previewContentTypeChange(db, actor, { key: 'post', expectedVersion: 1, patch: { taxonomies: [] }, strategies }, options)
await applyContentTypeChange(db, actor, { impactToken: impact.token, operationId, strategies }, options) // refuses when something changed since
```

`authorization.assert(db, actor, action, key)` is your function. It throws when this person may not do it, and what it reads with that `db` is checked again when the change is saved.

## More

| Import | What it has |
| --- | --- |
| `@openprim/content` | Everything above, and routes |
| `@openprim/content/feed` | RSS and JSON feeds: `feedFrom(db, { types: ['post'] }, 'rss', meta)` |
| `@openprim/content/fields` | An entry with its fields and blocks, from `@openprim/fields` or from you |
| `@openprim/content/migrate` | One file with all entries, to back up or to move, also with their fields |
| `@openprim/content/settings` | A key-value store for site settings |

```ts
import { exportContent, importContent } from '@openprim/content/migrate'

const file = await exportContent(db, actor, { types: ['post'], revisions: true }) // both are optional
await importContent(otherDb, actor, JSON.parse(JSON.stringify(file)), { mode: 'merge', sanitize })
```

The file has the entries, their categories and tags, and the types and statuses that they use. Without `types`, it also has the terms that no entry uses, when their taxonomy belongs to a content type. `revisions` adds their versions. `importContent` takes the entries with their categories and tags. When it adds or changes some of those, it needs `taxonomy.manage`. Autosaves are not in the file. A type that does not exist is an error. `exportContent` needs these rights, and names the types when one is missing:

- `content.export`, always
- `readProtected` of each type that has entries with a password. The file has their texts, and never a password
- `manageType` of each type with `canExport: false`
- the right to change the entries, when you ask for `revisions`

### Move a site with its fields

With `fields`, the file also has the fields and blocks of the entries. `startImport` brings all of it to another site, where nobody sees it until you publish it:

```ts
import { continueImport, exportContent, previewImport, publishImport, startImport, undoImport } from '@openprim/content/migrate'
import { recordFieldsTransfer } from '@openprim/fields/migrate'

const fields = recordFieldsTransfer({ authorization, sanitize, codeBlocks })
const file = await exportContent(db, actor, { types: ['post'], revisions: true, fields })

const options = { sanitize, fields } // the same for every step
const preview = await previewImport(otherDb, actor, file, { ...options, onConflict: 'keep' }) // writes nothing. { counts, conflicts, tooBig, fields }, and `fields` has its own `conflicts` and `tooBig`
let job = await startImport(otherDb, actor, file, { ...options, onConflict: 'keep' })
while (job.state === 'applying') job = await continueImport(otherDb, actor, job.id, file, options)

do job = await publishImport(otherDb, actor, job.id, options)
while (job.state === 'publishing')
```

- `onConflict` says what happens to a type, status, field group, term or entry that is here already: `refuse` stops the import, `keep` leaves it as it is, and `replace` takes what the file has. An entry that is kept keeps its fields, blocks and versions, too, and gets none of the file. When a field group is another one here, `keep` leaves it the current one, and the values of the file come with their version of it. An entry that is replaced has the fields and blocks of the file afterwards, and none when the file has none for it. Values of groups that the file does not know stay. When the entry has a password, replacing it needs `readProtected`, here and in `importContent`. When a read-only field of it would change, that needs `fields.editReadOnly`, and `fields.conflicts` of the preview names the entry and the field. A type, status or group that is the same here is no conflict, so between two sites of the same app `refuse` stops only for entries and terms that are here already.
- `undoImport` takes everything back, before or after you published it. Call it until the state is `undone`. It refuses when somebody changed something of it since. A category or tag that came with it stays when another record has it by now, such as a product.
- The person needs `content.import` and the rights of the types for what the file does, such as creating and publishing entries. A file with categories or tags needs `taxonomy.manage`, too. `authorization` of `recordFieldsTransfer` is the one that changes of field definitions ask, too. See `@openprim/fields`.
- Give `startImport` an `id` of yours, a UUID, and the same call gives the import that exists. `getImport` tells where it is.
- An entry with a picture needs `mayUseMedia`, which says whether it may be used here. Pictures themselves, shared blocks and people are not in the file. `remap` of `recordFieldsTransfer` finds them when they have other ids here. A shared block that is not here stops the import, and the error names it as `reusableBlock:<id>`.
- `onChange` returns queries of yours that are saved together with publishing or undoing, for example for an audit log.
- The file may have fields only for its own entries. Another one is refused before anything is written.
- For values in tables of your own, pass an object with the type `EntryPartsTransfer` as `fields`.

On D1, an import can have about 10,000 entries, terms and versions together, or 8,000 when they have fields, each of them up to 1.95 MB with what it replaces. `previewImport` and `startImport` say at once when it is more. With very many values, the 30 seconds that D1 gives a batch can be over earlier. Then nothing is changed. Postgres has no such limit.

When something is refused, the `publicError` of the error says what to answer, with a `code` and a `status` such as 404, 409 or 422. Most are a `ContentLifecycleError`. `exportContent` and `importContent` throw a `ContentMigrateError`, the calls for an import a `ContentImportError`, a missing right such as `content.export` or `fields.edit` is a `PermissionDeniedError`, and what is wrong with fields or blocks comes from `@openprim/fields`.

Entries from a version before content types were registered show up again after `await moveOldContent(db, { types })`. Run it once, after `pushSchema`, with all types of your code. When older entries have a type that is not among them, it changes nothing and names the type in an error. Add it, and say whether it is `public`.
