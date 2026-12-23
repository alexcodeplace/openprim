import { sql, type SQLWrapper } from 'drizzle-orm'
import { expect, it } from 'vitest'
import { createPgliteClient } from '../../db/src/postgres/pglite.js'
import { bookType } from './lifecycle.test-helpers.js'
import { contentModelForwardMigrationSql } from './migrations/content-model.js'
import { resolveContentType, resolveContentTypes } from './registry.js'
import { readRows } from './rows.js'
import { contentSchema } from './schema.js'
import { resolveContentStatus, resolveContentStatuses } from './status.js'
import { readFlatContentEntries } from './store.js'

const stamp = '2026-08-22T00:00:00.000Z'

it('reads definitions and entries with a PostgreSQL client and in a transaction alike', async () => {
  const db = createPgliteClient({ schema: contentSchema })
  try {
    await db.$client.exec(`CREATE TABLE content_entries (id uuid PRIMARY KEY, slug text NOT NULL, type text NOT NULL, title text NOT NULL, body text NOT NULL,
      status text NOT NULL, visibility text NOT NULL, published_at timestamptz(3), author text NOT NULL, created_at timestamptz(3) NOT NULL, updated_at timestamptz(3) NOT NULL)`)
    for (const statement of contentModelForwardMigrationSql('postgres')) await db.$client.exec(statement)
    const draft = { key: 'draft', label: 'Draft', published: false, internal: false, excludeFromSearch: true, publiclyQueryable: false, showInAdminAll: true, showInAdminStatusFilter: true, dateLabel: 'lastModified', transitionInput: 'none' }
    for (const [table, definition] of [['content_type_definitions', bookType()], ['content_status_definitions', draft]] as const) {
      await db.execute(sql`INSERT INTO ${sql.identifier(table)} (key, origin, version, active, current_revision, canonical_hash, definition, created_at, updated_at)
        VALUES (${definition.key}, 'db', 1, true, 1, 'hash', ${JSON.stringify(definition)}, ${stamp}, ${stamp})`)
    }
    await db.execute(sql`INSERT INTO content_entries (id, slug, type, title, body, status, visibility, author, created_at, updated_at, last_edited_by)
      VALUES (${crypto.randomUUID()}, 'first', 'book', 'First', '', 'draft', 'public', 'writer', ${stamp}, ${stamp}, 'writer')`)

    const read = async (reader: Parameters<typeof readRows>[0]) => ({
      types: await resolveContentTypes(reader), type: await resolveContentType(reader, 'book'),
      statuses: await resolveContentStatuses(reader), status: await resolveContentStatus(reader, 'draft'),
      entries: await readFlatContentEntries({ adapter: 'postgres', execute: ((query: SQLWrapper) => reader.execute(query)) as never }),
    })
    const direct = await read(db)
    expect(direct).toMatchObject({ types: [{ key: 'book' }], type: { key: 'book' }, statuses: [{ key: 'draft' }], status: { key: 'draft' }, entries: [{ slug: 'first' }] })
    expect(await db.transaction((tx) => read(tx))).toEqual(direct)
  } finally {
    await db.$client.close()
  }
}, 60_000)

it('says so when a client gives no rows', async () => {
  await expect(readRows({ execute: async () => undefined }, sql`SELECT 1`)).rejects.toThrow(TypeError)
})
