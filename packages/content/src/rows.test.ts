import { sql } from 'drizzle-orm'
import { system } from '@openprim/util/actor'
import { expect, it } from 'vitest'
import { createPgliteClient } from '../../db/src/postgres/pglite.js'
import { createEntry, getEntry } from './entries.js'
import { bookType } from './lifecycle.test-helpers.js'
import { startPg } from './pg-harness.js'
import { registerContentTypes } from './register.js'
import { resolveContentType, resolveContentTypes } from './registry.js'
import { readRows } from './rows.js'
import { contentSchema } from './schema.js'
import { resolveContentStatus, resolveContentStatuses } from './status.js'
import { pushSchema } from './tables.js'

const stamp = '2026-08-22T00:00:00.000Z'

it('reads definitions and entries with a PostgreSQL client and in a transaction alike', async () => {
  const db = createPgliteClient({ schema: contentSchema })
  try {
    await pushSchema(db as never)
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
      entry: await getEntry(reader as never, { ...system, userId: 'e' }, { type: 'book', slug: 'first' }),
    })
    const direct = await read(db)
    expect(direct).toMatchObject({ types: [{ key: 'book' }], type: { key: 'book' }, statuses: [{ key: 'draft' }], status: { key: 'draft' }, entry: { slug: 'first' } })
    expect(await db.transaction((tx) => read(tx))).toEqual(direct)
  } finally {
    await db.$client.close()
  }
}, 60_000)

it('takes an entry along that is being saved while its type changes', async () => {
  const { db, dbB, stop } = await startPg()
  try {
    await pushSchema(db)
    const post = { key: 'post', name: 'Post', public: true }
    await registerContentTypes(db, [post])
    let written = () => {}, mayCommit = () => {}
    const isWritten = new Promise<void>((resolve) => { written = resolve }), commit = new Promise<void>((resolve) => { mayCommit = resolve })
    const saving = db.transaction(async (tx) => {
      const entry = await createEntry(tx, system, { type: 'post', slug: 'meanwhile', title: 'Meanwhile', body: '' }, { sanitize: (html) => html })
      written()
      await commit
      return entry
    })
    await isWritten
    const changing = registerContentTypes(dbB, [{ ...post, name: 'Story' }])
    await new Promise((resolve) => setTimeout(resolve, 300))
    mayCommit()
    const [entry] = await Promise.all([saving, changing])
    expect(await getEntry(db, system, { id: entry.id })).toMatchObject({ slug: 'meanwhile', typeDefinitionRevision: 2 })
  } finally {
    await stop()
  }
}, 90_000)

it('says so when a client gives no rows', async () => {
  await expect(readRows({ execute: async () => undefined }, sql`SELECT 1`)).rejects.toThrow(TypeError)
})
