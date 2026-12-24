# @openprim/fields

Give products, posts or any other record fields of their own, and filter by them. Every field has a type and its rules, and the values live in your Postgres or Cloudflare D1.

More on the package page: [openprim.net/packages/fields](https://openprim.net/packages/fields)

```sh
npm install @openprim/fields @openprim/db drizzle-orm @electric-sql/pglite
```

```ts
import { fieldsSchema, getValues, pushSchema, queryEntities, registerFieldGroups, setValues } from '@openprim/fields'
import { pglite } from '@openprim/db/pglite'

const db = pglite(fieldsSchema)
await pushSchema(db)

// Once, when the app starts:
await registerFieldGroups(db, [{
  key: 'specs',
  label: 'Specifications',
  location: { entityType: 'product' },
  fields: [
    { key: 'material', label: 'Material', type: 'text', required: true },
    { key: 'weight_g', label: 'Weight in grams', type: 'number', min: 0 },
  ],
}])

const editor = { userId: 'user-1', capabilities: ['fields.edit'] }
const chair = { type: 'product', id: 'product-1' }
await setValues(db, editor, chair, { specs: { material: 'Oak', weight_g: 1200 } })

const { values, version } = await getValues(db, chair) // { specs: { material: 'Oak', weight_g: 1200 } }
await setValues(db, editor, chair, { specs: { weight_g: 1150 } }, { version })

const { entityIds } = await queryEntities(db, { entityType: 'product', facets: [{ field: 'weight_g', op: 'lt', value: 2000 }] })
```

The same calls work on Postgres and on Cloudflare D1. The example runs on PGlite, a Postgres that lives inside your process. In production, use another client from `@openprim/db`. With Drizzle Kit, export `fieldsSchema` from your schema file instead of calling `pushSchema`.

- `setValues` keeps the fields that you leave out, and `null` removes one. With `version`, it does not overwrite what somebody else saved in the meantime.
- `onChange` returns queries of yours, for example for an audit log. They are saved together with the values.
- `removeValues` deletes all fields of a record that you delete.
- A field with `readOnly` changes only when `actor` has the right `fields.editReadOnly`, or is `system` from `@openprim/util/actor`. Without it, a save that changes one throws `FieldValidationError`. That goes for blocks and options pages, too, and for an import that replaces a record. A new block or row can have the `defaultValue` of the field.
- Going back to a version with `restoreFieldsRevision` keeps today's value of read-only fields for somebody without that right. In a block or row that was gone, they get their default, or nothing. `kept` in the answer names them, for example `['sale.price']`, so your page can say so. It also names a value of the version that has no place any more, because its field is gone or has another type now.
- Rich text needs `sanitize`, a function that cleans HTML.

[Custom fields in Postgres that you can filter by, with Drizzle](https://openprim.net/guides/custom-fields-postgres-drizzle-eav) saves fields with a product, and filters a list of products by them.

You check whether someone may see or change a record. `setValues` and `removeValues` only ask for the right `fields.edit`, and `getValues` asks for nothing.

You also get repeaters, groups in groups, content blocks, options pages, revisions, and import and export. For these, write a group as a full definition, with `title`, `active` and `settings` for each field.

Blocks, options pages and versions take the same four things: the database, the person, what to do, and your options.

```ts
const options = { authorization } // throws when this person may not do it
const { version } = await getOptionsValues(db, actor, { key: 'site' }, options)
await setOptionsValues(db, actor, { key: 'site', values: { footer: { text: 'Hello' } }, expectedVersion: version, operationId }, options)
```

`getBlockDocument`, `setBlockDocument`, `deleteBlockDocument`, `captureFieldsRevision` and `restoreFieldsRevision` work the same way. They refuse when somebody else saved in the meantime, and the same `operationId` changes nothing the second time.

`saveBlocks(db, actor, { ref, document, version, parentRevisionId }, { codeBlocks, sanitize })` checks the blocks that somebody entered and saves them. A required field needs something in it, except in a stored block that nobody touched. Like `setValues`, it needs the right `fields.edit`, and you check whether this person may change the record. A page can have older and newer versions of the same block, and each is checked with its own definition. `recordOptions({ sanitize, mayLink })` gives the `options` for the other calls on the same terms.

For an entry of `@openprim/content`, pass `recordFields(options)` to `saveEntry` of `@openprim/content/fields`. It saves the entry, its fields and its blocks in one go:

```ts
import { loadEntry, saveEntry } from '@openprim/content/fields'
import { recordFields } from '@openprim/fields'

const fields = recordFields({ sanitize, mayLink, codeBlocks }) // the options of setValues and saveBlocks
const post = await loadEntry(db, editor, id, { fields })
await saveEntry(db, editor, id, { fields: { about: { place: 'Rome' } } }, { version: post.version, sanitize, fields })
```

For a record of your own, put the calls in [`together`](https://www.npmjs.com/package/@openprim/db). `recordFields` works there as well: `read` gives fields and blocks with one `version`, `save` saves them, and with `keepAs` it first keeps what was there, which `restore` brings back. You check whether this person may see and change the record.

On Postgres, two saves of the same record take turns, and a save waits for an import or a change of a definition. After ten seconds, or the `lock_timeout` of your transaction, it throws `busy` (`FIELDS_BUSY`, 503), and you can try it again. In a transaction of your own with several changes, always use the same order, or two of them can wait for each other until Postgres stops one: first the content entry or other rows of yours, then definitions and imports of fields, then the values of records, sorted by id.

On D1, a version of a record is one row of at most 2 MB. A larger record can be read and changed with `setValues`, but keeping a version of it throws `too-large` (`FIELDS_TOO_BIG`, 413).

## Fields in the browser

One route is the whole server side, in Astro, Hono or a Worker:

```ts
import { handleFields } from '@openprim/fields/http'

export const ALL = ({ request }: { request: Request }) =>
  handleFields(request, {
    db,
    origin: 'https://app.example.com',
    actor: (answer) => auth.require(request, 'editor', answer),
    mayEdit: ({ type, id }, actor) => type === 'product' && mayEditProduct(id, actor),
  })
```

`httpFields('/api/admin/fields')` from [`@openprim/fields-react`](https://www.npmjs.com/package/@openprim/fields-react) speaks to it. It has every call that the editors need:

| Calls | What they do |
| --- | --- |
| `getValues`, `setValues` | The values of a record, together with the groups that it has fields from |
| `getBlocks`, `setBlocks`, `removeBlocks` | The blocks of a record, with the `blocks` and `groups` for `BlockDocumentEditor` |
| `listRevisions`, `diffRevisions`, `saveRevision`, `restoreRevision` | What values and blocks were, and going back |
| `listOptionsPages`, `getOptionsPage`, `setOptionsValues` | Options pages, with the rights that each page names |
| `listGroups`, `createGroup`, `previewGroupChange`, `applyGroupChange`, and the same for blocks and options pages | Definitions, when you give `definitions` |

- `mayEdit` says whether this person may change this record. It is asked before anything of it is read, too.
- `where` tells what else is true for a record when a group is not for the whole type, for example `({ id }) => ({ subType: 'chair' })`.
- With `definitions`, people can also create and change groups, blocks and options pages. It takes the `options` of the next part.
- `codeBlocks` and `codePages` are the blocks and options pages in your code.
- `parentRevision` gives the id of your own version of the record, when it has versions, so that its blocks and field versions belong to it.
- It takes `sanitize`, `mayLink`, `media` and `onChange` as `setValues` does.

## Definitions that change while the app runs

`registerFieldGroups` is enough for the groups in your code. When people make groups in your admin page, `createFieldGroup` saves them. For a change, ask first what it would do to stored values, then do it:

```ts
const options = { authorization, onChange: (change) => [sql`INSERT INTO audit (what, who) VALUES (${change.action}, ${change.userId})`] }
const strategy = { kind: 'retainValues' } as const

const { token } = await previewFieldGroupChange(db, actor, { key: 'specs', expectedVersion: 1, patch, strategy }, options)
await applyFieldGroupChange(db, actor, { key: 'specs', impactToken: token, strategy, operationId }, options) // refuses when something changed since
```

`authorization` has two functions of yours, which throw when this person may not do it. They are asked before the change is saved. If a right has to be there still at the moment of saving, let `onChange` return a query that fails without it. Blocks and options pages have the same calls: `createFieldBlock`, `previewFieldBlockChange`, `applyFieldBlockChange`, `createOptionsPage`, `updateOptionsPage`, `previewOptionsPageDeactivation` and `applyOptionsPageDeactivation`.

To delete the values as well, make a backup with `exportFieldsBackup` and pass `backups`, which says where it is. `restoreFieldsBackup` brings them back. It asks `authorization` for `manageDefinitions` on the definition and for `write` on every record in the backup. For an options page, the person also needs the `manageCapability` of the page as it is now and as it was. A definition that your code owns is not replaced. On D1, the backup has to be in a table, and `backups.verify` and `backups.read` have to read it with the `db` they get.

## Move values to another site

For the fields of content, pass `recordFieldsTransfer(options)` of `@openprim/fields/migrate` as `fields` to `exportContent` and `startImport` of `@openprim/content/migrate`, which bring the entries, too. Its options are the ones of the steps below, and `remap`. For other records there are the same steps here:

```ts
import { continueFieldsImport, exportFields, publishFieldsImport, startFieldsImport } from '@openprim/fields/migrate'

const file = await exportFields(db, actor, { records: [{ type: 'product', id: 'p1' }], blocks: true }, options)
let job = await startFieldsImport(otherDb, actor, { file, onConflict: 'keep' }, options)
while (job.state === 'applying') job = await continueFieldsImport(otherDb, actor, { id: job.id }, options)
do job = await publishFieldsImport(otherDb, actor, { id: job.id }, options)
while (job.state === 'publishing')
```

`options` are the ones of the part above, and `sanitize` for rich text. The file has the groups with all their versions, and on request `revisions`, `blocks` and `optionsPages`. Passwords are never in it. Blocks in your code are not in it either, so give `codeBlocks`. `remap` finds records, people, files, terms and shared blocks that have another id here. With `refuse`, the default, an import stops when something of the file is here already. A definition that is the same here does not count. `keep` leaves such a record as it is, with its values, blocks and versions, and `replace` takes what the file has. When a group or block is another one here, `keep` leaves it the current one, and what the file has comes with its own version of it. `replace` needs `fields.editReadOnly` when it would change a read-only field of a record that is here. `previewFieldsImport` names the record and the field as `unauthorized`, and publishing and undoing such an import need the right, too. With `replaceRecords`, the records that you name lose what the file does not have for them, so export them with `blocks`. The text of a shared block is not in the file. When it is not here, the import stops and names it as `reusableBlock:<id>`. A file takes up to 10,000 records. `previewFieldsImport` says what is here already and what is missing, and `undoFieldsImport` takes everything back: call it until the state is `undone`.

On D1, a file can have about 8,000 records and versions together, each of them up to 1.95 MB with what it replaces. `previewFieldsImport` and `startFieldsImport` say at once when it is more. With very many values, the 30 seconds that D1 gives a batch can be over earlier. Then nothing is changed. Postgres has no such limit.

## From an older version

Stop the older version of your app. Then run `moveOldFields(db, { groups })` after `pushSchema`, with the groups from your code. It copies what is in `field_values` and `field_groups`, and leaves those tables as they are. On D1, call it again until `done` is true. Until then, reading and saving values throws.

Two kinds of records could each have a group with the same key, such as `specs`. Now a key belongs to one group, so `moveOldFields` calls them `product_specs` and `brand_specs`. Give it the groups with the key that they had, and use the new keys everywhere else.

When it finds values without a group, it throws and names them. Add the group, or say that you don't need them: `leave: ['old_group.title']`.
