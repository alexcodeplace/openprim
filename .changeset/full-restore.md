---
"@openprim/content": minor
"@openprim/fields": minor
---

Importing content restores everything a file holds, and asks for the rights that making the same changes by hand needs.

**What you have to do**

- Pass `{ sanitize }` as the last argument to `resumeContentImport` and `prepareResumeContentImportD1`, the same function you give `createContentEntry`. Imported entries and versions are stored as clean HTML. Your calls still compile without it, and import text, but a body with HTML is refused.
- When imported entries have a picture, pass `capabilities: { validateMediaRef }` along with `sanitize`, as you do for `createContentEntry`. A picture has an `id` and a `kind`, and the content type must support `featuredImage`.
- Finish or roll back the imports that are under way before you update.
- If you create the tables from `contentSchema` with Drizzle Kit, generate a migration. `content_entries`, `content_terms` and `content_revisions` have the column `host_session_id` now, which an import needs. Tables made with our own SQL already have it.
- Give people who may read content before it is published the `editOwn` or `editOthers` capability of its type. `read` covers published entries. This applies to lists, counts, single reads and exports. An export with versions needs the right to edit each entry, as reading its versions does.
- An import that changes field groups, blocks or options pages needs `manageDefinitions` for each of them, also when the file holds only versions of it, the `manageCapability` of each options page, and the `writeCapability` of a page whose values it writes. Put those capabilities on the principal of your import.
- If you use `importContent` from `@openprim/content/migrate`, the actor needs `canManageTaxonomy` when the archive adds or changes categories or tags.

**What else is new**

- An export says which entries have a password, never the password itself. An entry whose password is not known where you import it comes back private. Set a password and make it public again. `importContent` lists such entries in `closed`, and a content import plan counts them in `counts.locked`. Files from earlier versions do not say which entries had a password, so check those entries after you import them.
- `importContent` brings back categories and tags with their parents and every column of an entry, also from a file that was saved as JSON. Entries follow the content types and statuses as your site has them now. With `replace`, entries that stay keep their versions and their password, and when something cannot be restored, nothing is deleted.
- A content import plan reports a conflict when an entry or term belongs to a content type or taxonomy outside the import, and when a changed type or status is used by entries that are not part of the import. When a changed status or term belongs to other content types too, the plan asks for the rights on those as well.
- Starting an import on D1 works out the plan again and only accepts the same plan, as PostgreSQL already did. Planning and starting a large import take fewer than 50 statements each, the limit of one request on the free plan of Workers.
- Publishing an import and changing a content type or status wait for each other on PostgreSQL. When a type or status changed after the import was staged, publishing is refused, as on D1.
- Lists and counts show members-only entries to the people who may edit them, as reading one of them does.
- `resolveContentTypes`, `resolveContentType`, `resolveContentStatuses`, `resolveContentStatus`, `readFlatContentEntries` and `readFlatFieldValues` accept a PostgreSQL client itself, not only a transaction.
