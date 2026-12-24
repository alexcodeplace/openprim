import { sql } from 'drizzle-orm'
import { Miniflare } from 'miniflare'
import { afterEach, describe, expect, it } from 'vitest'
import type { Querier, TransactionalDatabase } from '@openprim/db'
import { createD1Client } from '@openprim/db/sqlite/d1'
import { createPgliteClient } from '../../db/src/postgres/pglite.js'
import type { Actor } from './authz.js'
import { exportContent, importContent, ContentMigrateError, type ContentArchive } from './migrate.js'
import { contentModelForwardMigrationSql } from './migrations/content-model.js'
import { contentRevisionsMigrationSql } from './revisions.js'
import { contentSchema, type ContentSchema } from './schema.js'
import { getBySlug } from './store.js'
import { contentTaxonomyMigrationSql } from './taxonomy.js'

type Db = Querier<ContentSchema>
const admin: Actor = { id: 'admin', canEditAny: true, canPublish: true, canManageTaxonomy: true }
const sanitize = (raw: string) => raw.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const day = (n: number) => `2026-03-${String(n).padStart(2, '0')}T10:00:00.000Z`
const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => { await Promise.all(cleanups.splice(0).map((cleanup) => cleanup())) })

const POSTGRES_ENTRIES = `CREATE TABLE content_entries (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), slug text NOT NULL, type text NOT NULL,
  title text NOT NULL, body text NOT NULL DEFAULT '', status text NOT NULL DEFAULT 'draft', visibility text NOT NULL DEFAULT 'public',
  published_at timestamptz(3), author text NOT NULL, created_at timestamptz(3) NOT NULL DEFAULT now(), updated_at timestamptz(3) NOT NULL DEFAULT now());
  CREATE UNIQUE INDEX content_entries_type_slug_uq ON content_entries (type, slug)`
const D1_TABLES = [
  `CREATE TABLE content_entries (id TEXT PRIMARY KEY, slug TEXT NOT NULL, type TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
    status TEXT NOT NULL, visibility TEXT NOT NULL, published_at TEXT, author TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  'CREATE UNIQUE INDEX content_entries_type_slug_uq ON content_entries (type, slug)',
  'CREATE TABLE content_terms (id TEXT PRIMARY KEY, taxonomy TEXT NOT NULL, slug TEXT NOT NULL, name TEXT NOT NULL, parent_id TEXT, depth INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, host_session_id TEXT)',
  'CREATE TABLE content_entry_terms (entry_id TEXT NOT NULL, term_id TEXT NOT NULL, PRIMARY KEY (entry_id, term_id))',
]

async function postgres(): Promise<Db> {
  const db = createPgliteClient({ schema: contentSchema })
  cleanups.push(() => db.$client.close())
  const statements = [POSTGRES_ENTRIES, ...contentModelForwardMigrationSql('postgres'), contentRevisionsMigrationSql(), contentTaxonomyMigrationSql()]
  for (const statement of statements) await db.$client.exec(statement)
  return db as unknown as Db
}

async function d1(): Promise<Db> {
  const worker = new Miniflare({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'] })
  cleanups.push(() => worker.dispose())
  const db = createD1Client<ContentSchema>(await worker.getD1Database('DB'), { schema: contentSchema })
  for (const statement of [...D1_TABLES, ...contentModelForwardMigrationSql('d1')]) await db.execute(sql.raw(statement))
  return db as unknown as Db
}

async function term(db: Db, n: number, taxonomy: string, slug: string, parent: number | null = null, depth = 0) {
  await db.execute(sql`INSERT INTO content_terms (id, taxonomy, slug, name, parent_id, depth, created_at)
    VALUES (${id(n)}, ${taxonomy}, ${slug}, ${slug.toUpperCase()}, ${parent === null ? null : id(parent)}, ${depth}, ${day(1)})`)
}

async function entry(db: Db, n: number, slug: string, over: Partial<Record<'type' | 'status' | 'visibility' | 'publishedAt' | 'deletedAt' | 'excerpt' | 'format', string>> & { parent?: number; terms?: number[]; order?: number } = {}) {
  await db.execute(sql`INSERT INTO content_entries (id, slug, type, title, body, status, visibility, published_at, author, created_at, updated_at,
      parent_id, menu_order, excerpt, featured_media, format, deleted_at, last_edited_by)
    VALUES (${id(n)}, ${slug}, ${over.type ?? 'post'}, ${`Title of ${slug}`}, ${`<p>${slug}</p>`}, ${over.status ?? 'published'}, ${over.visibility ?? 'public'},
      ${over.publishedAt ?? null}, 'writer', ${day(1)}, ${day(2)}, ${over.parent ? id(over.parent) : null}, ${over.order ?? 0}, ${over.excerpt ?? ''},
      ${JSON.stringify({ kind: 'image', id: slug })}, ${over.format ?? null}, ${over.deletedAt ?? null}, 'editor')`)
  for (const n2 of over.terms ?? []) await db.execute(sql`INSERT INTO content_entry_terms (entry_id, term_id) VALUES (${id(n)}, ${id(n2)})`)
}

async function site(db: Db) {
  await term(db, 101, 'category', 'music')
  await term(db, 102, 'category', 'albums', 101, 1)
  await term(db, 103, 'tag', 'live')
  await term(db, 104, 'tag', 'unused')
  await entry(db, 1, 'first', { publishedAt: day(3), excerpt: 'Short', format: 'gallery', terms: [102, 103], order: 4 })
  await entry(db, 2, 'about', { type: 'page', publishedAt: day(3) })
  await entry(db, 3, 'team', { type: 'page', status: 'scheduled', publishedAt: '2099-01-01T00:00:00.000Z', parent: 2 })
  await entry(db, 4, 'gone', { status: 'trashed', deletedAt: day(5), visibility: 'private' })
}

const asFile = (archive: ContentArchive) => JSON.parse(JSON.stringify(archive)) as ContentArchive
const content = (archive: ContentArchive) => ({ ...asFile(archive), exportedAt: '' })
const count = async (db: Db, table: string) => {
  const result = await db.execute(sql.raw(`SELECT COUNT(*) AS n FROM ${table}`)) as unknown
  const rows = Array.isArray(result) ? result : (result as { rows: unknown[] }).rows
  return Number((rows[0] as { n: unknown }).n)
}

describe.each([['Postgres', postgres], ['D1', d1]] as const)('restoring an archive on %s', (_name, open) => {
  it('brings everything back into an empty database from a file', async () => {
    const db = await open()
    await site(db)
    const archive = asFile(await exportContent(db, { actor: admin }))
    expect(archive.entries.map(({ sticky }) => sticky)).toEqual([false, false, false, false])
    const empty = await open()
    expect(await importContent(empty, archive, { actor: admin, mode: 'merge', sanitize })).toEqual({ imported: 4, skipped: 0, conflicts: [] })
    const again = await exportContent(empty, { actor: admin })
    expect(content(again).entries).toEqual(content(archive).entries)
    expect(again.entries[0]!.terms.map((each) => each.slug)).toEqual(['live', 'albums'])
  })

  it('reads an archive of an earlier version, which has the terms only on the entries', async () => {
    const db = await open()
    await site(db)
    const { terms: _terms, ...archive } = asFile(await exportContent(db, { actor: admin }))
    // The parent of a category was never in those archives.
    const empty = await open()
    await term(empty, 101, 'category', 'music')
    expect((await importContent(empty, archive, { actor: admin, mode: 'merge', sanitize })).conflicts).toEqual([])
    expect((await exportContent(empty, { actor: admin })).entries[0]!.terms.map((each) => each.slug)).toEqual(['live', 'albums'])
  })

  it('leaves out an entry whose category cannot be restored, and says so', async () => {
    const db = await open()
    await site(db)
    const archive = asFile(await exportContent(db, { actor: admin }))
    archive.terms = archive.terms?.filter((each) => each.slug !== 'music')
    const empty = await open()
    const report = await importContent(empty, archive, { actor: admin, mode: 'merge', sanitize })
    expect(report).toMatchObject({ imported: 3, skipped: 1 })
    expect(report.conflicts).toEqual([expect.stringMatching(/^post\/first: category\/albums .*parent/)])
  })

  it('needs the right to manage terms when the archive adds some', async () => {
    const db = await open()
    await site(db)
    const archive = asFile(await exportContent(db, { actor: admin }))
    const empty = await open()
    await expect(importContent(empty, archive, { actor: { ...admin, canManageTaxonomy: false }, mode: 'merge', sanitize })).rejects.toMatchObject({ name: 'ContentAuthzError' })
    expect(await count(empty, 'content_entries')).toBe(0)
  })

  it('updates every column of an older entry', async () => {
    const db = await open()
    await site(db)
    const archive = asFile(await exportContent(db, { actor: admin }))
    await db.execute(sql`UPDATE content_entries SET excerpt = 'Old', menu_order = 0, format = NULL, updated_at = ${day(1)} WHERE id = ${id(1)}`)
    await db.execute(sql`DELETE FROM content_entry_terms`)
    expect(await importContent(db, archive, { actor: admin, mode: 'merge', sanitize })).toMatchObject({ imported: 1, skipped: 3, conflicts: [] })
    expect(content(await exportContent(db, { actor: admin }))).toEqual(content(archive))
  })

  it('binds entries to the types and statuses as this site has them now', async () => {
    const db = await open()
    await site(db)
    const archive = asFile(await exportContent(db, { actor: admin }))
    const other = await open()
    for (const [table, key, revision] of [['content_type_definitions', 'post', 3], ['content_status_definitions', 'published', 2]] as const) {
      await other.execute(sql`INSERT INTO ${sql.identifier(table)} (key, origin, version, active, current_revision, canonical_hash, definition, created_at, updated_at)
        VALUES (${key}, 'db', ${revision}, true, ${revision}, 'hash', '{}', ${day(1)}, ${day(1)})`)
    }
    await importContent(other, archive, { actor: admin, mode: 'merge', sanitize })
    expect((await exportContent(other, { actor: admin })).entries.map((each) => [each.slug, each.typeDefinitionRevision, each.statusDefinitionRevision]))
      .toEqual([['first', 3, 2], ['about', 1, 2], ['team', 1, 1], ['gone', 3, 1]])
  })

  it('takes the author for an entry that does not say who edited it last', async () => {
    const db = await open()
    await site(db)
    const archive = asFile(await exportContent(db, { actor: admin }))
    archive.entries[0]!.lastEditedBy = ''
    const other = await open()
    expect(await importContent(other, archive, { actor: admin, mode: 'merge', sanitize })).toMatchObject({ imported: 4, conflicts: [] })
    expect((await exportContent(other, { actor: admin })).entries[0]!.lastEditedBy).toBe('writer')
  })

  it('keeps an entry under its parent when the parent is here under another id', async () => {
    const db = await open()
    await site(db)
    const archive = asFile(await exportContent(db, { actor: admin }))
    const other = await open()
    await entry(other, 50, 'about', { type: 'page', publishedAt: day(3) })
    expect(await importContent(other, archive, { actor: admin, mode: 'merge', sanitize })).toMatchObject({ imported: 3, skipped: 1, conflicts: [] })
    expect((await exportContent(other, { actor: admin })).entries.find((each) => each.slug === 'team')!.parentId).toBe(id(50))
  })

  it('does not write two entries over one when an address has moved on', async () => {
    const db = await open()
    await site(db)
    const archive = asFile(await exportContent(db, { actor: admin }))
    const [first] = archive.entries
    archive.entries = [{ ...first!, slug: 'first-old', updatedAt: day(9) as never }, { ...first!, id: id(60), title: 'Second', updatedAt: day(9) as never }]
    const run = () => importContent(db, archive, { actor: admin, mode: 'merge', sanitize })
    expect(await run()).toMatchObject({ imported: 1, conflicts: [expect.stringMatching(/^post\/first: slug/)] })
    expect(await getBySlug(db, 'post', 'first-old', admin)).toMatchObject({ id: id(1), title: 'Title of first' })
    expect(await run()).toMatchObject({ imported: 1, conflicts: [] })
    expect(await getBySlug(db, 'post', 'first', admin)).toMatchObject({ id: id(60), title: 'Second' })
  })

  it.each([['menuOrder', 'last'], ['commentStatus', 'maybe'], ['sticky', 'yes'], ['featuredMedia', 'image.png']])('leaves out an entry whose %s does not fit, and imports the others', async (field, value) => {
    const db = await open()
    await site(db)
    const archive = asFile(await exportContent(db, { actor: admin }))
    Object.assign(archive.entries[3]!, { [field]: value })
    expect(await importContent(await open(), archive, { actor: admin, mode: 'merge', sanitize }))
      .toMatchObject({ imported: 3, skipped: 1, conflicts: [expect.stringContaining(`post/gone: ${field}`)] })
  })

  it('exports whether an entry has a password, and restores it closed where the password is not known', async () => {
    const db = await open()
    await site(db)
    await db.execute(sql`INSERT INTO content_password_credentials (entry_id, credential_version, credential, created_at, updated_at) VALUES (${id(1)}, 'v1', 'stored-credential', ${day(1)}, ${day(1)})`)
    const archive = asFile(await exportContent(db, { actor: admin }))
    expect(archive.entries.map((each) => each.passwordProtected)).toEqual([true, false, false, false])
    expect(JSON.stringify(archive)).not.toContain('stored-credential')
    const empty = await open()
    expect(await importContent(empty, archive, { actor: admin, mode: 'merge', sanitize })).toEqual({ imported: 4, skipped: 0, conflicts: [], closed: ['post/first'] })
    expect((await exportContent(empty, { actor: admin })).entries[0]!.visibility).toBe('private')
    expect(await getBySlug(empty, 'post', 'first', null)).toBeNull()
    expect(await getBySlug(empty, 'page', 'about', null)).toMatchObject({ visibility: 'public' })
  })
})

describe('replacing all content', () => {
  const replace = (db: Db, archive: ContentArchive) => importContent(db as unknown as TransactionalDatabase<ContentSchema>, archive, { actor: admin, mode: 'replace', sanitize })

  it('gives back exactly what the archive holds, terms included', async () => {
    const db = await postgres()
    await site(db)
    const archive = asFile(await exportContent(db, { actor: admin }))
    await entry(db, 9, 'new-since-then', { terms: [103] })
    await db.execute(sql`UPDATE content_entries SET title = 'Changed', slug = 'changed' WHERE id = ${id(1)}`)
    await db.execute(sql`UPDATE content_terms SET name = 'Changed' WHERE id = ${id(102)}`)
    await db.execute(sql`DELETE FROM content_entry_terms WHERE term_id = ${id(102)}`)
    expect(await replace(db, archive)).toEqual({ imported: 4, skipped: 0, conflicts: [] })
    expect(content(await exportContent(db, { actor: admin }))).toEqual(content(archive))
  })

  it('gives back the same into an empty database', async () => {
    const db = await postgres()
    await site(db)
    const archive = asFile(await exportContent(db, { actor: admin }))
    const empty = await postgres()
    await replace(empty, archive)
    expect(content(await exportContent(empty, { actor: admin }))).toEqual(content(archive))
  })

  it('keeps the versions and the password of an entry that stays', async () => {
    const db = await postgres()
    await site(db)
    await db.execute(sql`INSERT INTO content_password_credentials (entry_id, credential_version, credential) VALUES (${id(1)}, 'v1', 'stored-credential')`)
    await db.execute(sql`INSERT INTO content_revisions (entry_id, title, body, slug, type, editor) VALUES (${id(1)}, 'Before', '', 'first', 'post', 'editor')`)
    const archive = asFile(await exportContent(db, { actor: admin }))
    expect(await replace(db, archive)).toEqual({ imported: 4, skipped: 0, conflicts: [] })
    expect([await count(db, 'content_revisions'), await count(db, 'content_password_credentials')]).toEqual([1, 1])
    expect(await getBySlug(db, 'post', 'first', null)).toMatchObject({ passwordProtected: true, body: '' })
  })

  it('swaps the addresses of two entries back', async () => {
    const db = await postgres()
    await site(db)
    const archive = asFile(await exportContent(db, { actor: admin }))
    for (const [n, slug] of [[2, 'x'], [3, 'about'], [2, 'team']] as const) await db.execute(sql`UPDATE content_entries SET slug = ${slug} WHERE id = ${id(n)}`)
    await replace(db, archive)
    expect(content(await exportContent(db, { actor: admin }))).toEqual(content(archive))
  })

  it.each<[string, (archive: ContentArchive) => void]>([
    ['a category whose parent is nowhere', (archive) => {
      const term = archive.entries[0]!.terms.find((each) => each.slug === 'albums')!
      Object.assign(term, { id: id(201), parentId: id(202) })
      archive.terms = [{ ...term }]
    }],
    ['the same entry twice', (archive) => { archive.entries.push(archive.entries[0]!) }],
    ['a date that is none', (archive) => { archive.entries[0]!.publishedAt = 'yesterday' as never }],
    ['a body that is no text', (archive) => { archive.entries[0]!.body = null as never }],
  ])('deletes nothing when the archive has %s', async (_what, damage) => {
    const db = await postgres()
    await site(db)
    const archive = asFile(await exportContent(db, { actor: admin }))
    const before = content(await exportContent(db, { actor: admin }))
    damage(archive)
    await expect(replace(db, archive)).rejects.toBeInstanceOf(ContentMigrateError)
    expect(content(await exportContent(db, { actor: admin }))).toEqual(before)
    await expect(replace(db, archive)).rejects.toThrow(/nothing was deleted/)
  })
})
