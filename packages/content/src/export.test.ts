import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { system, type Actor } from '@openprim/util/actor'
import { bothDatabases } from './d1-harness.js'
import { createEntry, publish, setEntryPassword, updateEntry } from './entries.js'
import { parseContentImport } from './import.js'
import { exportContent } from './migrate.js'
import type { ContentPasswordAdapter } from './model.js'
import { registerContentTypes } from './register.js'
import { defineContentType } from './registry.js'
import { pushSchema } from './tables.js'

const types = [
  { key: 'book', name: 'Book', public: true, taxonomies: ['tag'] }, { key: 'page', name: 'Page', public: true },
  { ...defineContentType({ key: 'note', name: 'Note', public: true }), canExport: false },
]
const limits = { maxBytes: 2_000_000, maxDefinitions: 100, maxEntries: 100, maxRevisions: 100, batchSize: 10 }
const options = { sanitize: (html: string) => html }
const passwords: ContentPasswordAdapter = {
  hash: async (password) => ({ credential: `hashed ${password}`, version: 'v1' }), verify: async () => true, issueProof: async () => 'proof', verifyProof: async () => true,
}
const having = (...more: string[]): Actor => ({ userId: 'helper', capabilities: ['content.export', ...more] })
const [parent, tag, old] = ['a', 'b', 'c'].map((letter) => `00000000-0000-4000-8000-00000000000${letter}`) as [string, string, string]
let count = 0

describe.each(await bothDatabases())('the file with all content on %s', (name, { db, stop }) => {
  beforeAll(async () => {
    await pushSchema(db)
    await registerContentTypes(db, types)
    for (const [id, slug, above, depth] of [[parent, 'music', null, 0], [tag, 'live', parent, 1], [old, 'earlier', null, 0]] as const) {
      await db.execute(sql`INSERT INTO taxonomy_terms (id, taxonomy, slug, name, parent_id, depth, created_at) VALUES (${id}, 'tag', ${slug}, ${slug}, ${above}, ${depth}, '2026-03-01T10:00:00.000Z')`)
    }
  })
  afterAll(() => stop())
  const entry = (type: string, more: object = {}) => createEntry(db, system, { type, slug: `entry-${++count}`, title: 'One', body: 'The text', ...more }, options)
  const forbidden = (types: string) => ({ name: 'ContentMigrateError', code: 'forbidden', detail: expect.stringContaining(types) })

  it('has the entries with their terms, types, statuses and versions, and the staged import reads it', async () => {
    const { id } = await entry('book', { termIds: [old] })
    await updateEntry(db, system, id, { title: 'Two', termIds: [tag] }, options)
    const file = await exportContent(db, having('book.editOthers'), { types: ['book'], revisions: true })
    expect(file.entries).toMatchObject([{ id, title: 'Two', terms: [{ slug: 'live' }] }])
    expect(file.terms!.map(({ slug }) => slug).sort()).toEqual(['earlier', 'live', 'music'])
    expect(file).toMatchObject({ types: [{ key: 'book', versions: [{ revision: 1 }] }], revisions: [{ entryId: id, title: 'One', termIds: [old], snapshot: { body: 'The text' } }] })
    expect(file.statuses).toContainEqual(expect.objectContaining({ key: 'draft' }))

    const read = (value: object) => parseContentImport(new TextEncoder().encode(JSON.stringify(value)), limits)
    const bundle = await read(file)
    expect(bundle).toMatchObject({ entries: [{ id, termIds: [tag] }], taxonomies: [{ key: 'tag' }], revisions: [{ termIds: [old] }] })
    expect(await read(bundle)).toEqual(bundle) // files of the earlier kind
    await expect(read({ ...file, types: [] })).rejects.toMatchObject({ code: 'validation' })
    await expect(read({ ...file, more: 1 })).rejects.toMatchObject({ code: 'validation', field: 'more' })
    expect(await exportContent(db, having(), { types: ['book'] })).not.toHaveProperty('revisions')
  })

  it('needs content.export, and the right to change the entries for their versions', async () => {
    await expect(exportContent(db, { userId: 'u', capabilities: ['book.editOthers'] })).rejects.toMatchObject({ name: 'PermissionDeniedError' })
    await expect(exportContent(db, having(), { types: ['book'], revisions: true })).rejects.toMatchObject(forbidden('of book'))
    await publish(db, system, (await entry('book')).id)
    await expect(exportContent(db, having('book.editOthers'), { types: ['book'], revisions: true })).rejects.toMatchObject(forbidden('of book'))
    expect((await exportContent(db, having('book.editOthers', 'book.editPublished'), { types: ['book'], revisions: true })).entries).toHaveLength(2)
  })

  it('needs readProtected of every type with a password, and names them', async () => {
    const protectedOnes = [await entry('page'), await entry('book')]
    expect((await exportContent(db, having(), { types: ['page'] })).entries).toMatchObject([{ body: 'The text' }])
    for (const { id } of protectedOnes) await setEntryPassword(db, system, id, 'open', { passwords })
    await expect(exportContent(db, having(), { types: ['page', 'book'] })).rejects.toMatchObject(forbidden('of book, page'))
    await expect(exportContent(db, having('book.readProtected'), { types: ['page', 'book'] })).rejects.toMatchObject(forbidden('of page'))
    for (const actor of [having('book.readProtected', 'page.readProtected'), system]) {
      const file = await exportContent(db, actor, { types: ['page', 'book'] })
      expect(file.entries.filter(({ passwordProtected }) => passwordProtected).map(({ body }) => body)).toEqual(['The text', 'The text'])
      expect(JSON.stringify(file)).not.toContain('hashed')
    }
  })

  it('needs manageType of a type that is not for export', async () => {
    await expect(exportContent(db, having('book.readProtected', 'page.readProtected'))).rejects.toMatchObject(forbidden('of note'))
    const file = await exportContent(db, having('book.readProtected', 'page.readProtected', 'note.manageType'))
    expect(file.types).toHaveLength(3)
  })

  it('has the statuses that the versions had', async () => {
    await registerContentTypes(db, [...types, { key: 'notice', name: 'Notice', public: true }])
    const { id } = await entry('notice')
    await updateEntry(db, system, id, { title: 'Two' }, options)
    await publish(db, system, id)
    const file = await exportContent(db, system, { types: ['notice'], revisions: true })
    expect(file.statuses!.map((status) => (status as { key: string }).key)).toEqual(expect.arrayContaining(['draft', 'published']))
  })

  it('never has something that looks like a password', async () => {
    const { id } = await entry('page')
    await updateEntry(db, system, id, { title: 'Two' }, options)
    await db.execute(sql`UPDATE content_revisions SET snapshot = ${JSON.stringify({ metadata: { credential: 'blocked' } })} WHERE entry_id = ${id}`)
    await expect(exportContent(db, system, { types: ['page'], revisions: true })).rejects.toMatchObject({ detail: expect.stringContaining('snapshot.metadata.credential') })
  })

  it('says so when there is no such type, and when no type is chosen', async () => {
    await expect(exportContent(db, system, { types: ['page', 'pages'] })).rejects.toMatchObject({ code: 'invalid', detail: expect.stringMatching(/ pages$/) })
    await expect(exportContent(db, system, { types: [] })).rejects.toMatchObject({ code: 'invalid' })
  })

  it('has entries of a type that is not registered here, or that names no rights, and asks for the rights that it would get', async () => {
    const file = (...more: string[]) => exportContent(db, having('content.export', ...more), { types: ['old', 'bare'], revisions: true })
    await db.execute(sql`INSERT INTO content_type_definitions (key, origin, version, active, current_revision, canonical_hash, definition, created_at, updated_at)
      VALUES ('bare', 'db', 1, true, 1, 'hash', '{}', '2026-03-01T10:00:00.000Z', '2026-03-01T10:00:00.000Z')`)
    for (const type of ['old', 'bare']) {
      const id = crypto.randomUUID()
      await db.execute(sql`INSERT INTO content_entries (id, slug, type, title, body, status, visibility, author, created_at, updated_at, last_edited_by)
        VALUES (${id}, ${type}, ${type}, 'Old', 'The text', 'draft', 'public', 'writer', '2026-03-01T10:00:00.000Z', '2026-03-01T10:00:00.000Z', 'writer')`)
      await db.execute(sql`INSERT INTO content_password_credentials (entry_id, credential_version, credential, created_at, updated_at) VALUES (${id}, 'v1', 'hashed', '2026-03-01T10:00:00.000Z', '2026-03-01T10:00:00.000Z')`)
    }
    await expect(file()).rejects.toMatchObject(forbidden('readProtected, because entries have a password, of bare, old'))
    await expect(file('old.readProtected', 'bare.readProtected')).rejects.toMatchObject(forbidden('of bare, old'))
    const all = await file('old.readProtected', 'bare.readProtected', 'old.editOthers', 'bare.editOthers')
    expect([all.entries.map(({ type }) => type).sort(), all.types!.length]).toEqual([['bare', 'old'], 1])
    expect((await exportContent(db, system, { types: ['old', 'bare'], revisions: true })).entries).toHaveLength(2)
  })

  it.runIf(name === 'D1')('was all true at one moment', async () => {
    const { id } = await entry('page', { title: 'Before' })
    let changed = false
    const busy = new Proxy(db, { get(client, key, self) {
      if (key !== 'execute' || changed) return Reflect.get(client, key, self)
      return async (query: Parameters<typeof db.execute>[0]) => {
        changed = true
        await updateEntry(db, system, id, { title: 'After' }, options)
        return db.execute(query)
      }
    } })
    expect((await exportContent(busy, system, { types: ['page'] })).entries.find((each) => each.id === id)).toMatchObject({ title: 'After' })
  })
})
