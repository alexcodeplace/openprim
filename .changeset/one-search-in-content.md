---
"@openprim/content": minor
---

Content has one search, on Postgres and on D1. It finds the entries that this person may read and that have all of the words, the best match first, with the words marked.

| Before | After |
|---|---|
| `contentSearchMigrationSql(table, config)`, `contentFts5MigrationSql` from `@openprim/content/search-sqlite` | `await pushSearch(db, { language })`, or `contentSearchSql(adapter, { language })`, a list of statements |
| `createContentSearchProvider({ textSearchConfig })` on Postgres, `createContentSqliteSearchProvider()` from `@openprim/content/search-sqlite` on D1 | `createContentSearchProvider({ types, language })` on both |
| `searchEntities({ content }, { query, ctx: { db, viewer } })` | `searchEntities({ content }, { query, ctx: { db, actor } })`, with `actor: null` for a visitor |
| `createContentPostgresSearchAdapter()` in `capabilities.search` of a list | `listEntries(db, actor, { search: 'some words' })` |
| type `ContentSearchCtx` from `@openprim/content/search-sqlite`: `{ db, viewer }` | from `@openprim/content`: `{ db, actor }` |
| type `ContentSearchAdapter` | gone |

Run `pushSearch(db)` once. An index from before stays as it is and keeps working.
