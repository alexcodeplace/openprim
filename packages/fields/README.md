# @openprim/fields

Add custom fields and content blocks to any record, and filter records by field.

More on the package page: [openprim.net/packages/fields](https://openprim.net/packages/fields)

```sh
npm install @openprim/fields @openprim/db drizzle-orm @electric-sql/pglite
```

```ts
import { fieldsSchema, getValues, pushSchema, queryEntities, registerFieldGroups, setValues } from '@openprim/fields'
import { createPgliteClient } from '@openprim/db/postgres/pglite'

const db = createPgliteClient({ schema: fieldsSchema })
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
- Rich text needs `sanitize`, a function that cleans HTML.

You check whether someone may see or change a record. `setValues` and `removeValues` only ask for the right `fields.edit`, and `getValues` asks for nothing.

You also get repeaters, groups in groups, content blocks, options pages, revisions, and import and export. For these, write a group as a full definition, with `title`, `active` and `settings` for each field.

## Definitions that change while the app runs

`registerFieldGroups` is enough for the groups in your code. When people make groups in your admin page, `createFieldGroup` saves them. For a change, ask first what it would do to stored values, then do it:

```ts
const options = { authorization, onChange: (change) => [sql`INSERT INTO audit (what, who) VALUES (${change.action}, ${change.userId})`] }
const strategy = { kind: 'retainValues' } as const

const { token } = await previewFieldGroupChange(db, actor, { key: 'specs', expectedVersion: 1, patch, strategy }, options)
await applyFieldGroupChange(db, actor, { key: 'specs', impactToken: token, strategy, operationId }, options) // refuses when something changed since
```

`authorization` has two functions of yours, which throw when this person may not do it. Blocks and options pages have the same calls: `createFieldBlock`, `previewFieldBlockChange`, `applyFieldBlockChange`, `createOptionsPage`, `updateOptionsPage`, `previewOptionsPageDeactivation` and `applyOptionsPageDeactivation`.

To delete the values as well, make a backup with `exportFieldsBackup` and pass `backups`, which says where it is. `restoreFieldsBackup` brings them back. On D1, the backup has to be in a table, and `backups.verify` and `backups.read` have to read it with the `db` they get.

## From an older version

Run `moveOldFields(db, { groups })` once after `pushSchema`, with the groups from your code. It copies what is in `field_values` and `field_groups`, and leaves those tables as they are. On D1, call it again until `done` is true.
