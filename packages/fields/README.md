# @openprim/fields

Add custom fields and content blocks to any record, and filter records by field.

More on the package page: [openprim.net/packages/fields](https://openprim.net/packages/fields)

```sh
npm install @openprim/fields @openprim/db drizzle-orm @electric-sql/pglite
```

```ts
import { defineFieldGroup, fieldsSchema, getEntityValues, setEntityValues } from '@openprim/fields'
import { createPgliteClient } from '@openprim/db/postgres/pglite'

const db = createPgliteClient({ schema: fieldsSchema })

const specs = defineFieldGroup({
  key: 'specs',
  label: 'Specifications',
  location: { entityType: 'product' },
  fields: [
    { key: 'material', label: 'Material', type: 'text', required: true },
    { key: 'weight_g', label: 'Weight in grams', type: 'number', min: 0 },
  ],
})

const ref = { entityType: 'product', entityId: 'product-1' }
await setEntityValues(db, { id: 'user-1', canEditFields: true }, {
  ref, groupId: specs.key, resolved: specs, values: { material: 'Oak', weight_g: 1200 },
})

const values = await getEntityValues(db, ref, { entityType: 'product', codeGroups: [specs] })
```

Create the tables from `fieldsSchema` with your migration tool. The example runs on PGlite, a Postgres that lives inside your process. In production, use another client from `@openprim/db`.

You also get content blocks, options pages, revisions, filtering by field, and import and export.

In a block or on an options page, a field with `readOnly: true` changes only when the principal has the capability `fields.editReadOnly`, or is `system`. That goes for going back to an older version, too. A new block or row can have the `defaultValue` of the field.

The actor says what someone can do, for example `canEditFields`. Check that the record is theirs before you call `setEntityValues` or `deleteEntityValues`.
