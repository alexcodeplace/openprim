import { sql } from 'drizzle-orm'
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core'
import { Miniflare } from 'miniflare'
import { afterEach, describe, expect, it } from 'vitest'
import { createD1Client } from '@openprim/db/sqlite/d1'
import { bookType, lifecycleFixture, reader } from './lifecycle.test-helpers.js'
import { contentModelForwardMigrationSql } from './migrations/content-model.js'
import { buildContentQueryPredicate, listPage, prepareContentListD1, type ContentListQuery } from './query.js'
import { defineContentType, resolveContentTypes } from './registry.js'
import { defineContentStatus, resolveContentStatuses } from './status.js'

const visibleId = '11111111-1111-4111-8111-111111111111'
const hiddenId = '22222222-2222-4222-8222-222222222222'
const termId = '33333333-3333-4333-8333-333333333333'
const fixed = '2026-08-23T06:00:00.000Z'
const workers: Miniflare[] = []
afterEach(async () => { await Promise.all(workers.splice(0).map((worker) => worker.dispose())) })

async function fixture() {
  const worker = new Miniflare({
    modules: true,
    script: 'export default { fetch(){ return new Response("ok") } }',
    d1Databases: ['DB'],
  })
  workers.push(worker)
  const binding = await worker.getD1Database('DB')
  await binding.exec(`
    CREATE TABLE content_entries (id TEXT PRIMARY KEY, slug TEXT NOT NULL, type TEXT NOT NULL, title TEXT NOT NULL,
      body TEXT NOT NULL, status TEXT NOT NULL, visibility TEXT NOT NULL, published_at TEXT, author TEXT NOT NULL,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE content_terms (id TEXT PRIMARY KEY, taxonomy TEXT NOT NULL, slug TEXT NOT NULL, name TEXT NOT NULL,
      parent_id TEXT, depth INTEGER NOT NULL);
    CREATE TABLE content_entry_terms (entry_id TEXT NOT NULL, term_id TEXT NOT NULL, PRIMARY KEY(entry_id, term_id));
  `.replace(/\n\s*/g, ' '))
  const db = createD1Client(binding)
  for (const statement of contentModelForwardMigrationSql('d1')) await db.execute(sql.raw(statement))

  const types = await resolveContentTypes(db, { codeTypes: [defineContentType(bookType())] })
  const draft = defineContentStatus({
    key: 'draft',
    label: 'Draft',
    published: false,
    internal: false,
    excludeFromSearch: true,
    publiclyQueryable: false,
    showInAdminAll: true,
    showInAdminStatusFilter: true,
    dateLabel: 'lastModified',
    transitionInput: 'none',
  })
  const statuses = await resolveContentStatuses(db, { codeStatuses: [draft] })
  const typeRevision = types[0]!.revision
  const statusRevision = statuses[0]!.revision
  await db.execute(sql`INSERT INTO content_entries
    (id, slug, type, title, body, status, visibility, author, created_at, updated_at, type_definition_revision, status_definition_revision)
    VALUES (${visibleId}, 'visible', 'book', 'Z Visible', '', 'draft', 'public', 'writer', ${fixed}, ${fixed}, ${typeRevision}, ${statusRevision}),
           (${hiddenId}, 'private', 'book', 'A Private', '', 'draft', 'private', 'writer', ${fixed}, ${fixed}, ${typeRevision}, ${statusRevision})`)
  await db.execute(sql`INSERT INTO content_terms VALUES (${termId}, 'book-topic', 'one', 'One', NULL, 0)`)
  await db.execute(sql`INSERT INTO content_entry_terms VALUES (${visibleId}, ${termId}), (${hiddenId}, ${termId})`)
  const editor = { ...reader, capabilities: new Set(['read', 'edit_others']) }
  return { db, context: { principal: editor, types, statuses } }
}

describe('D1 counted content pages', () => {
  it('counts and projects the same authorized snapshot including taxonomy filters and terms', async () => {
    const { db, context } = await fixture()
    const query: ContentListQuery = {
      types: ['book'],
      statuses: ['draft'],
      taxonomy: [{ taxonomy: 'book-topic', termIds: [termId] }],
      date: { field: 'updatedAt', after: new Date(fixed), before: new Date(fixed) },
      orderBy: 'title',
      direction: 'asc',
      page: 1,
      pageSize: 1,
    }
    const prepared = prepareContentListD1(db, query, context)
    const snapshot = prepared.decode(await db.batch(prepared.items))
    expect(snapshot).toMatchObject({
      page: {
        items: [{ id: visibleId, terms: [{ id: termId, taxonomy: 'book-topic' }] }],
        page: 1,
        totalItems: 1,
        totalPages: 1,
      },
      statusCounts: { draft: 1 },
    })

    const empty = prepareContentListD1(db, { ...query, page: 2 }, context)
    expect(empty.decode(await db.batch(empty.items)).page).toMatchObject({ items: [], totalItems: 1, page: 2 })

    await db.execute(sql`UPDATE content_entries SET visibility = 'private' WHERE id = ${visibleId}`)
    expect(prepared.decode(await db.batch(prepared.items))).toMatchObject({
      page: { items: [], totalItems: 0, totalPages: 0 },
      statusCounts: { draft: 0 },
    })
  })

  it('keeps exact type, status, revision and visibility authorization in a large native batch', async () => {
    const [{ db, context }, postgres] = await Promise.all([fixture(), lifecycleFixture()])
    try {
      const book = context.types[0]!
      const draft = context.statuses[0]!
      const statuses = [
        draft,
        ...Array.from({ length: 64 }, (_, index) => ({ ...draft, key: `workflow_${index}`, revision: 2 })),
      ]
      const lastStatus = statuses.at(-1)!
      const types = [
        { ...book, statusKeys: undefined },
        {
          ...book, key: 'custom', revision: 4, statusKeys: [lastStatus.key],
          capabilities: { ...book.capabilities, readPrivate: 'custom_private' },
        },
        { ...book, key: 'closed', statusKeys: [] },
        { ...book, key: 'restricted', capabilities: { ...book.capabilities, read: 'restricted_read' } },
        ...Array.from({ length: 12 }, (_, index) => ({ ...book, key: `kind_${index}`, statusKeys: undefined })),
      ]
      const principal = { ...reader, member: true, capabilities: new Set(['read', 'custom_private', 'edit_others']) }
      const largeContext = { principal, types, statuses }
      const rows = [
        { type: 'book', typeRevision: 1, status: lastStatus.key, statusRevision: 2, visibility: 'public' },
        { type: 'custom', typeRevision: 4, status: lastStatus.key, statusRevision: 2, visibility: 'members' },
        { type: 'custom', typeRevision: 4, status: lastStatus.key, statusRevision: 2, visibility: 'private' },
        { type: 'custom', typeRevision: 4, status: 'draft', statusRevision: 1, visibility: 'public' },
        { type: 'custom', typeRevision: 4, status: lastStatus.key, statusRevision: 1, visibility: 'public' },
        { type: 'custom', typeRevision: 1, status: lastStatus.key, statusRevision: 2, visibility: 'public' },
        { type: 'custom', typeRevision: 4, status: lastStatus.key, statusRevision: 2, visibility: 'public', deletedAt: fixed },
        { type: 'closed', typeRevision: 1, status: 'draft', statusRevision: 1, visibility: 'public' },
        { type: 'restricted', typeRevision: 1, status: 'draft', statusRevision: 1, visibility: 'public' },
      ].map((row, index) => ({ ...row, id: crypto.randomUUID(), title: `Entry ${index}` }))
      const request: ContentListQuery = { statuses: [lastStatus.key], orderBy: 'title', direction: 'asc' }
      for (const row of rows) {
        const insert = sql`INSERT INTO content_entries
          (id, slug, type, title, body, status, visibility, author, created_at, updated_at,
            type_definition_revision, status_definition_revision, deleted_at, last_edited_by)
          VALUES (${row.id}, ${row.id}, ${row.type}, ${row.title}, '', ${row.status}, ${row.visibility}, 'writer',
            ${fixed}, ${fixed}, ${row.typeRevision}, ${row.statusRevision}, ${row.deletedAt ?? null}, 'writer')`
        await Promise.all([db.execute(insert), postgres.db.execute(insert)])
      }

      await postgres.db.execute(sql`INSERT INTO content_entries
        (id, slug, type, title, body, status, visibility, author, created_at, updated_at,
          type_definition_revision, status_definition_revision, last_edited_by)
        VALUES (${visibleId}, 'visible', 'book', 'Z Visible', '', 'draft', 'public', 'writer', ${fixed}, ${fixed}, 1, 1, 'writer'),
          (${hiddenId}, 'private', 'book', 'A Private', '', 'draft', 'private', 'writer', ${fixed}, ${fixed}, 1, 1, 'writer')`)
      const prepared = prepareContentListD1(db, request, largeContext)
      const native = prepared.decode(await db.batch(prepared.items))
      const callback = await postgres.db.transaction(async tx => {
        const page = await listPage(tx, request, largeContext)
        const scope = buildContentQueryPredicate({}, largeContext)
        const counts = await tx.execute<{ status: string; total: string }>(sql`
          SELECT status, COUNT(*) AS total FROM content_entries WHERE ${scope} GROUP BY status`)
        return { page, statusCounts: Object.fromEntries(counts.map(({ status, total }) => [status, Number(total)])) }
      })
      expect(native.page).toEqual(callback.page)
      const nonemptyCounts = Object.fromEntries(Object.entries(native.statusCounts).filter(([, total]) => total > 0))
      expect(nonemptyCounts).toEqual(callback.statusCounts)
      const nativeScope = buildContentQueryPredicate({}, largeContext, 'sqlite')
      expect(new SQLiteSyncDialect().sqlToQuery(nativeScope).params).toHaveLength(4)
      expect(native.page.items.map(item => item.id)).toEqual(rows.slice(0, 3).map(row => row.id))
      expect(native.page.totalItems).toBe(3)
      expect(native.statusCounts[lastStatus.key]).toBe(3)

      const unrestricted = prepareContentListD1(db, {}, largeContext)
      const all = unrestricted.decode(await db.batch(unrestricted.items))
      expect(all.page.totalItems).toBe(4)
      expect(all.page.items.map(item => item.id)).not.toContain(hiddenId)
      expect(all.statusCounts.draft).toBe(1)
    } finally {
      await postgres.stop()
    }
  }, 90_000)

  it('rejects a read beyond the D1 parameter cap before preparing any item', async () => {
    const { context } = await fixture()
    const includeIds = Array.from({ length: 101 }, () => crypto.randomUUID())
    expect(() => prepareContentListD1({ prepare() { throw new Error('prepared too early') } }, { includeIds }, context))
      .toThrow(expect.objectContaining({ code: 'validation', field: 'd1BindParameters' }))
  })
})
