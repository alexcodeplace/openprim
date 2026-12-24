# Terms for any kind of record

`@openprim/taxonomy` keeps categories, tags and other terms, and says which records have them. A record is a type and an id that the app chooses, so posts, products and customers can use one store. It works on Postgres and Cloudflare D1.

## Why

Terms were a part of `@openprim/content`. An app that wanted categories for its products had to install a CMS for them, and its products could not have them anyway: the table of assignments had a foreign key to the entries. The tree, its rules and the assignments need nothing from a CMS.

## Tables

| `taxonomy_terms` | Postgres | D1 |
| --- | --- | --- |
| `id` | `uuid`, primary key | `text`, primary key |
| `taxonomy`, `slug`, `name` | `text`, not null | the same |
| `parent_id` | `uuid`, to `taxonomy_terms`, restrict | `text`, the same |
| `depth` | `integer`, not null, 0 | the same |
| `import_id` | `text`, null | the same |
| `pending` | `boolean`, not null, false | `integer`, 0 or 1 |
| `created_at` | `timestamptz`, not null | `text`, ISO 8601 |

Unique: taxonomy, parent (the root counts as one) and slug. Index: taxonomy and parent.

| `taxonomy_assignments` | Both |
| --- | --- |
| `entity_type`, `entity_id` | `text`, not null |
| `term_id` | to `taxonomy_terms`, cascade |

Primary key: all three. Index: term and entity type.

`entity_id` has no foreign key, because the package can't know the table. Whoever deletes a record removes its assignments in the same write, with `removeAssignments`.

`import_id` says which import a term came from. While `pending` is true, no function of this package shows the term or accepts it. It still has its address and its parent: nobody else gets its slug there, its parent counts as one with children, and it moves along with its parent. An importer sets `pending` to false in the write that publishes the import.

The Drizzle tables are exported from `./schema`, and `pushSchema`, `taxonomyMigrationSql()` and `taxonomyD1Sql()` create them, as in `@openprim/menus`.

## Terms

`TermRef` is `{ id, taxonomy, slug, name, parentId, depth }`.

| Call | Result |
| --- | --- |
| `listTerms(db, taxonomy)` | All terms, parents before their children, then by name |
| `createTerm(db, actor, { taxonomy, slug, name, parentId? }, options?)` | The new term |
| `updateTerm(db, actor, id, { slug?, name?, parentId? }, options?)` | The changed term. What is below it moves along |
| `deleteTerm(db, actor, id, { children?, onChange? })` | `children: 'refuse'` is the default. `'moveUp'` gives them the parent of the deleted term |
| `mergeTerm(db, actor, id, intoId, options?)` | The term that stays. It gets the records and the children of the other one, which is deleted |
| `countTerms(db, { taxonomy, entityType, among? })` | `Map` from term id to how many records have it. `among` is a query of the record ids that count |

- A term is at most 6 levels below the root (`MAX_TERM_DEPTH`). Taxonomy, slug and name are trimmed and can't be empty. Taxonomy and slug have at most 200 characters, because Postgres has no room for more in an index.
- Changes of one taxonomy take turns: a lock on Postgres, and on D1 a check in the same batch that the terms are the ones the plan was made with.
- `mergeTerm` refuses a term of another taxonomy, a term below the one that goes, a child whose slug is taken there, and children that would be too deep there. Nothing changes then. A record that has both terms keeps one assignment.
- `children: 'moveUp'` refuses a child whose slug is taken one level up.
- `countTerms` has 0 for a term that no record has. Records of the terms below it do not count for it.
- `onChange(change)` returns queries that are saved together with the change, or not at all. `change` has `action` (`term.created`, `term.updated`, `term.removed`), `type` (the taxonomy), `id`, `userId`, `at`, `before` and `after`. A call that changes several terms calls it once for each, and a term that only gets another `depth` is one of them.

## Records

| Call | Result |
| --- | --- |
| `setTerms(db, actor, { entityType, entityId, termIds })` | Replaces the terms of one record. An empty list removes them all |
| `termsOf(db, entityType, ids)` | `Map` from record id to its terms, ordered by depth, name and id. A record without terms has an empty list |

`setTerms` refuses ids that aren't terms, pending ones included, with a `TermValidationError` for `termIds`. Entity type and id have at most 200 characters, and no spaces around them. Two calls for one record take turns, and so do `setTerms` and a `mergeTerm` or `deleteTerm` of the same terms. Whether the actor may change the record is a question for the app, which it answers before the call.

## For a package that writes its own records

`@openprim/taxonomy/sql` has the parts for a query or an atomic write of another package. They check no rights and run nothing.

| Part | What it is |
| --- | --- |
| `assignedTerms(entityType)` | A subquery with `record_id`, `id`, `taxonomy`, `slug`, `name`, `parent_id` and `depth`, for `FROM` or `EXISTS` |
| `assignmentWrites(dialect, entityType, records)` | Queries that replace the terms of each `{ id, termIds }` |
| `removeAssignments(entityType, records, { taxonomy? })` | A query that removes the assignments of the records in `records`, a subquery or list. It runs before the records are deleted |
| `termsUnchanged(dialect, terms)` | A condition: all these terms are still there and as they were read, and not pending unless they were read with `pending: true`. It does not notice a new term. For `checks` in `writeOnce`, which only D1 looks at |
| `termsLock(taxonomy)` | The name of the lock under which the terms of a taxonomy change on Postgres. For `lock` in `writeOnce` |

One query takes a list as one JSON value, because D1 allows 100 values in a query. `assignmentWrites` makes several queries when a value would be too large for D1, which takes 2 MB. It also takes pending terms, because an importer needs that.

`record_id` is a text. On Postgres, compare a uuid with it as `CAST(id AS text)`.

## Archives

`@openprim/taxonomy/migrate` puts terms of a file into a database: `readArchiveTerm(value)`, `planTerms(wanted, current, mode)` and `termWrites(plan)`. `merge` only adds what is missing, and `replace` takes the terms back to what the file says. A term that is here under another id is used as it is. The plan names every term that can't be restored and why, before anything is written. That includes one whose id, address or parent belongs to a pending term. Whoever runs the plan takes `termsLock` on Postgres before reading `current`, and checks on D1 `termsUnchanged` for all of `current`, and that there are still as many terms.

## Rights

`taxonomy.manage` for the calls that change terms, and `taxonomy.assign` for `setTerms`, both by `assertCan` of `@openprim/util/actor`. Reads have none: terms are public in most apps, and an app with private ones checks before it reads.

## Errors

| Error | `publicError` |
| --- | --- |
| `TermConflictError` | `TERM_ADDRESS_TAKEN`, 409 |
| `TermCycleError`, `TermValidationError` | `TERM_INVALID`, 422 |
| `TermHasChildrenError` | `TERM_HAS_CHILDREN`, 409 |
| `TermNotFoundError` | `TERM_NOT_FOUND`, 404 |

## First consumer

`@openprim/content` uses this package and has no terms of its own any more. `content_terms`, `content_entry_terms` and `@openprim/content`'s `listTerms`, `createTerm`, `updateTerm` and `deleteTerm` are gone, without a replacement under the old names. Its `pushSchema` creates the tables of this package first. Its entity type is `content`. Entries and their terms are still saved together, on both databases. The changeset has the SQL that moves existing rows.

- Choosing the terms of an entry needs `manageTerms` of its content type, besides the right to edit the entry, as before. `taxonomy.assign` doesn't allow it. Only creating, changing and deleting terms is `taxonomy.manage` now.
- A file with terms needs `taxonomy.manage` to be imported, and `manageTerms` of the types that use them.
- On Postgres, saving an entry locks the rows of its terms, as `setTerms` does. Publishing or undoing an import, and `importContent` with `replace`, take `termsLock`, because they change the terms themselves.
- Undoing an import takes away the terms that came with it, apart from those that something outside the import has by now, and the terms above these.
- A version whose terms were deleted since comes back without them.
- A file with all content has the terms of its entries and of the taxonomies that a content type names, and not those of other records.

## Not included

- An order chosen by hand, descriptions, pictures and other fields of a term. `@openprim/fields` can hold them, by term id.
- Which taxonomies exist, and which record types may use them. The app knows that.
- Translated names.
