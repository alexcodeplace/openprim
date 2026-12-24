# Fields of entries, without installing them

`@openprim/content` can load, save, version, export and import the fields and blocks of an entry together with the entry. The app passes in what does it. `@openprim/content` knows no other package for this, and `@openprim/fields` has a maker that fits.

## Why

An app without fields installed `@openprim/fields` with `@openprim/content`, because two subpaths imported it. An app that keeps such values in another way could not use those subpaths at all. An optional dependency is installed by default, so it is no answer.

## Load and save

```ts
import { loadEntry, saveEntry } from '@openprim/content/fields'
import { recordFields } from '@openprim/fields'

const fields = recordFields({ sanitize, mayLink })
const loaded = await loadEntry(db, actor, id, { fields })
await saveEntry(db, actor, id, { title, fields: { about: { rank: 2 } } }, { version: loaded.version, sanitize, fields })
```

`loadEntry`, `saveEntry` and `restoreEntryVersion` do what they did. The options that belong to fields (`mayLink`, `media`, `fieldTypes`, `cloneResolver`, `codeBlocks`, `blockPolicy`) go to `recordFields` and not to the call. On the call they would do nothing, so each of them is a `TypeError` that names it. `fields` is required, and `recordType` stays an option of the call.

`@openprim/content/fields` declares what it needs as `EntryParts<Values, Blocks>`. Values and blocks are opaque to it: it hands them on and never looks inside. `record` is `{ type, id }`.

| Member | What it does |
| --- | --- |
| `none` | `{ fields, blocks }` of a record that has nothing. Shown when the text is hidden |
| `read(db, actor, record)` | `{ fields, blocks, version }`. One `version` for both |
| `filled(db, actor, record, given, version)` | The name of the first part in `given` that already has something in it, or undefined. Refuses another `version` |
| `save(db, actor, record, given, change)` | Saves `given`, which can be empty. It is called for every save |
| `restore(db, actor, record, change)` | Makes the record what it was in the version `change.from`, and gives the names of what stayed because the person may not change it |
| `problem(error)` | `'changed'` when somebody else saved in between, `'other-operation'` when an operation id was used for something else, or undefined |

`change` has:

- `version`: from `read`. Without it, the record is new.
- `keepAs`: an id. What the record is now is kept under it before anything changes, also when `given` is empty.
- `operationId` and `repeated`: the id of the change, and whether the entry was saved under it before. Then nothing is written, and it is an error when `given` has a part that was not in the first call. `restore` gives the names that it gave the first time.
- `where`: the type, status, author, terms, template, parent and format of the entry, for rules about where a field belongs.

Every call gets the `db` of `together` from `@openprim/db/one-write`, so the entry and its parts are saved together or not at all, on Postgres and D1. An implementation writes through that `db` only.

`content` puts its own part and the `version` of `read` into one text for the app, and gives `read`'s part back as it was. An implementation can use any text.

The rights stay where they are: `content` asks for the ones of the entry, and the implementation for its own.

## Export and import

`exportContent`, `previewImport`, `startImport`, `continueImport`, `publishImport`, `undoImport` and `getImport` take `fields`, made with `recordFieldsTransfer(options)` of `@openprim/fields/migrate`. `recordType` is an option of the call here, too, and it is the same for every step. `recordFieldsTransfer` refuses it with a `TypeError`. `sanitize` of the call is for the entries, and the one of `recordFieldsTransfer` for the fields. The type of `fields` in `content` is `EntryPartsTransfer<File>`:

| Member | What it does |
| --- | --- |
| `maxRecords` | How many records one file takes |
| `export(db, actor, { records, revisions })` | `{ file, complete }`. `complete` is false when the person may not read all of it |
| `recordsIn(file)` | The records that a file is about, versions included |
| `preview(db, actor, input)` | Counts and conflicts |
| `start(db, actor, { id, ...input })` | Starts the import with this id |
| `continue(db, actor, { id, file })` | Brings the next part, with `{ state }` |
| `publish` and `undo` with `{ id }` | All of it in one call, with `{ state }` |
| `get(db, actor, { id })` | `{ state }`, or `null` when there is no import with this id |

`input` is `{ file, onConflict, type, keep?, replace?, idHere(kind, id) }`. `keep` and `replace` are the entries that are here already, as `{ type, id }`. `idHere` gives the id that an entry, term or version of the file has in this database, or undefined when it is not in the file. The implementation asks it first, and then its own `remap` option. For a reference to an entry that is not in the file, `recordFieldsTransfer` keeps the id and does not ask `remap`, as before.

`ContentArchive` is generic over the file, `unknown` by default. A file that comes from outside is checked by whoever reads it. `content` still refuses a file with fields of something that is not one of its entries, before anything is written. That also goes for a record of another type.

## In `@openprim/fields`

`recordFields(options)` and `recordFieldsTransfer(options)` know a record by type and id, and nothing of content. Everything that reads the tables of fields is in `@openprim/fields`, the receipts of operations included.

The types are declared on both sides, and neither package imports the other's. `content` has `@openprim/fields` as a `devDependency`, with a test that the makers fit the types, and the tests of saving, restoring and transfer run with them.

## Not included

- A default. A call to `@openprim/content/fields` without `fields` does not compile, and at runtime it is a `TypeError` that names the option.
- Several implementations at once.
