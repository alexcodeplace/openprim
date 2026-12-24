---
"@openprim/content": minor
---

Categories and tags are now in `@openprim/taxonomy`, so your products and customers can have them, too. `@openprim/content` installs that package and uses its tables. An entry still gets its terms with `termIds`, and they are saved together with it.

Before you start the new version, move your terms with the SQL below. Until then your entries show none.

| Before | After |
| --- | --- |
| `listTerms`, `createTerm`, `updateTerm`, `deleteTerm` and their errors from `@openprim/content/taxonomy` | the same names from `@openprim/taxonomy` |
| `TermRef` from `@openprim/content` | `TermRef` from `@openprim/taxonomy` |
| `contentTerms` and `contentEntryTerms` | `taxonomyTerms` and `taxonomyAssignments` from `@openprim/taxonomy/schema` |
| the right `content.manageTerms` | `taxonomy.manage`. `startImport` asks for it, too, when the file has terms, and `importContent` when it adds or changes some |
| the right `manageTerms` of a type, such as `post.manageTerms` | the same, to choose the terms of an entry |

- Give `taxonomy.manage` to everybody who had `content.manageTerms`, and to those who import files with terms.
- `pushSchema` creates the tables of `@openprim/taxonomy`, too. In your own migration files, put `taxonomyMigrationSql()` or `taxonomyD1Sql()` before the statements of `contentMigrationSql`. With Drizzle Kit, also export the tables of `@openprim/taxonomy/schema`.
- Going back to a version of an entry works when one of its terms was deleted since. That term is left out. Until now it was refused.
- Files that `exportContent` wrote before can still be imported. A new file has the terms of your entries and of the taxonomies that your content types name, and not those that only other records have.
- `undoImport` leaves a term that came with the import when something else has it by now, such as a product, and the terms above it. Until now it took such a term off entries of other types.
- If you delete rows of `content_entries` with SQL of your own, run `removeAssignments('content', ids)` from `@openprim/taxonomy/sql` before it. The tables don't do that for you any more. `remove` does.

**Move your terms**

1. Stop the old version, or let nobody write.
2. Create the new tables: run `pushSchema`, or your migration.
3. Run the SQL for your database. It moves the terms, says which entries have them, and empties the old tables. Terms of an import that isn't published stay hidden. If you also need `moveOldContent`, call it after this.
4. Start the new version. When everything is there, drop the old tables: `DROP TABLE content_entry_terms; DROP TABLE content_terms;`

With Drizzle Kit, the generated migration drops the old tables. Put this SQL into that file, after the new tables are created and before the old ones are dropped.

You can run it again: the second time there is nothing left to move, so it changes nothing. When you have already made a new term with the same taxonomy, parent and slug as an old one, it stops with an error and changes nothing. Give one of the two another slug then. If `content_terms` has no column `host_session_id`, because it comes from a very old version, add it first: `ALTER TABLE content_terms ADD COLUMN host_session_id text;`

```sql
-- Postgres: one statement, so all of it happens or nothing
DO $$
BEGIN
  LOCK TABLE content_terms, content_entry_terms IN EXCLUSIVE MODE;
  INSERT INTO taxonomy_terms (id, taxonomy, slug, name, parent_id, depth, import_id, pending, created_at)
    SELECT id, taxonomy, slug, name, parent_id, depth, host_session_id,
      host_session_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM content_import_journal AS transfer
        WHERE transfer.host_session_id = content_terms.host_session_id AND transfer.state = 'published'),
      created_at
    FROM content_terms
    ON CONFLICT (id) DO NOTHING;
  INSERT INTO taxonomy_assignments (entity_type, entity_id, term_id)
    SELECT 'content', CAST(entry_id AS text), term_id FROM content_entry_terms
    ON CONFLICT DO NOTHING;
  DELETE FROM content_entry_terms;
  UPDATE content_terms SET slug = CAST(id AS text), parent_id = NULL;
  DELETE FROM content_terms;
END $$;
```

For D1, put it into one migration file of Wrangler, or run its statements in one `batch`. Then all of it happens or nothing.

```sql
-- D1
INSERT INTO taxonomy_terms (id, taxonomy, slug, name, parent_id, depth, import_id, pending, created_at)
  SELECT id, taxonomy, slug, name, parent_id, depth, host_session_id,
    host_session_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM content_import_journal AS transfer
      WHERE transfer.host_session_id = content_terms.host_session_id AND transfer.state = 'published'),
    created_at
  FROM content_terms WHERE true
  ON CONFLICT (id) DO NOTHING;
INSERT INTO taxonomy_assignments (entity_type, entity_id, term_id)
  SELECT 'content', entry_id, term_id FROM content_entry_terms WHERE true
  ON CONFLICT DO NOTHING;
DELETE FROM content_entry_terms;
UPDATE content_terms SET slug = id, parent_id = NULL;
DELETE FROM content_terms;
```
