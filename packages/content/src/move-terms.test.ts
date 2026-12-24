import { readdirSync, readFileSync } from 'node:fs'
import type { D1BatchItem, D1Client } from '@openprim/db/d1'
import { createTerm, listTerms, termsOf, type TaxonomyDb } from '@openprim/taxonomy'
import { system } from '@openprim/util/actor'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bothDatabases } from './d1-harness.js'
import { getEntry, listEntries, restoreRevision } from './entries.js'
import { registerContentTypes } from './register.js'
import { readRows } from './rows.js'
import { pushSchema } from './tables.js'

/** The SQL that people copy: from the changeset, or from the changelog once it is released, where it is indented. */
function publishedSql(database: 'Postgres' | 'D1'): string {
  const changesets = new URL('../../../.changeset/', import.meta.url)
  const texts = [new URL('../CHANGELOG.md', import.meta.url), ...readdirSync(changesets).filter((name) => name.endsWith('.md')).map((name) => new URL(name, changesets))]
    .map((url) => readFileSync(url, 'utf8'))
  const blocks = texts.flatMap((text) => [...text.matchAll(/^( *)```sql\n([\s\S]*?)^\1```/gm)].map(([, indent, code]) => code!.replaceAll(new RegExp(`^${indent}`, 'gm'), '')))
  const found = blocks.filter((block) => new RegExp(`^-- ${database}\\b`).test(block) && block.includes('content_entry_terms'))
  expect(found).toHaveLength(1)
  return found[0]!
}
/** What `pushSchema` of version 0.5.1 made. */
const oldTables = (database: 'postgres' | 'd1') => readFileSync(new URL(`fixtures/tables-0.5.1.${database}.sql`, import.meta.url), 'utf8')

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const at = '2026-03-01T10:00:00.000Z'
const [music, jazz, live, open, done, gone] = [1, 2, 3, 4, 5, 6].map(id) as [string, string, string, string, string, string]
const [first, binned, waiting] = [11, 12, 13].map(id) as [string, string, string]

describe.each(await bothDatabases())('the SQL that moves the terms of 0.5.1 on %s', (name, { db, stop }) => {
  const terms = db as unknown as TaxonomyDb, onD1 = name === 'D1'
  const run = async (text: string) => {
    if (!onD1) return void await db.execute(sql.raw(text))
    const client = db as unknown as D1Client, statements = text.split(/;\s*\n/).filter((statement) => statement.trim() !== '')
    await client.batch(statements.map((statement) => client.prepare(sql.raw(statement))) as [D1BatchItem, ...D1BatchItem[]])
  }
  const move = () => run(publishedSql(onD1 ? 'D1' : 'Postgres'))
  const oldTerm = (key: string, taxonomy: string, slug: string, parent: string | null = null, host: string | null = null) =>
    db.execute(sql`INSERT INTO content_terms (id, taxonomy, slug, name, parent_id, depth, created_at, host_session_id)
      VALUES (${key}, ${taxonomy}, ${slug}, ${slug.toUpperCase()}, ${parent}, ${parent === null ? 0 : 1}, ${at}, ${host})`)
  const version = (n: number, title: string, termIds: string[]) => {
    const snapshot = { slug: 'first', title, body: '', excerpt: '', visibility: 'public', author: 'writer', termIds, parentId: null, menuOrder: 0, templateKey: null, featuredMedia: null, commentStatus: 'open', pingStatus: 'open', sticky: false, format: null }
    return db.execute(sql`INSERT INTO content_revisions (id, entry_id, title, body, slug, type, editor, created_at, term_ids, snapshot)
      VALUES (${id(n)}, ${first}, ${title}, '', 'first', 'post', 'writer', ${at}, ${JSON.stringify(termIds)}, ${JSON.stringify(snapshot)})`)
  }
  const moved = async () => ({
    terms: await readRows(db, sql`SELECT id, taxonomy, slug, name, parent_id, depth, import_id, pending, created_at FROM taxonomy_terms ORDER BY id`),
    assignments: await readRows<{ entity: string; term: string }>(db, sql`SELECT entity_id AS entity, term_id AS term FROM taxonomy_assignments WHERE entity_type = 'content' ORDER BY entity_id, term_id`),
  })
  const left = async () => [await readRows(db, sql`SELECT id FROM content_terms`), await readRows(db, sql`SELECT term_id FROM content_entry_terms`)].map((rows) => rows.length)

  beforeAll(async () => {
    await run(oldTables(onD1 ? 'd1' : 'postgres'))
    await oldTerm(music, 'topic', 'music')
    await oldTerm(jazz, 'topic', 'jazz', music)
    await oldTerm(live, 'tag', 'live')
    await oldTerm(open, 'topic', 'open', music, 'open-import')
    await oldTerm(done, 'topic', 'done', null, 'done-import')
    for (const [n, host, state] of [[21, 'open-import', 'staged'], [22, 'done-import', 'published']] as const) {
      await db.execute(sql`INSERT INTO content_import_journal (import_id, host_session_id, manifest_hash, plan_hash, state) VALUES (${id(n)}, ${host}, 'm', 'p', ${state})`)
    }
    for (const [key, slug, status, host, deleted, termIds] of [
      [first, 'first', 'published', null, null, [jazz, live, done]], [binned, 'binned', 'trashed', null, at, [live]], [waiting, 'waiting', 'draft', 'open-import', null, [open, live]],
    ] as const) {
      await db.execute(sql`INSERT INTO content_entries (id, slug, type, title, status, published_at, author, created_at, updated_at, deleted_at, last_edited_by, host_session_id)
        VALUES (${key}, ${slug}, 'post', ${slug}, ${status}, ${status === 'published' ? at : null}, 'writer', ${at}, ${at}, ${deleted}, 'writer', ${host})`)
      for (const termId of termIds) await db.execute(sql`INSERT INTO content_entry_terms (entry_id, term_id) VALUES (${key}, ${termId})`)
    }
    await version(31, 'With jazz', [jazz])
    await version(32, 'With a term that is gone', [gone, live])

    await pushSchema(db)
    await registerContentTypes(db, [{ key: 'post', name: 'Post', public: true, taxonomies: ['topic', 'tag'] }])
    await move()
  }, 90_000)
  afterAll(() => stop())

  it('takes along the tree and the entries, also of one in the trash', async () => {
    const { terms: rows, assignments } = await moved()
    expect(rows.map((row) => ({ ...row, depth: Number(row.depth), pending: Boolean(row.pending), created_at: new Date(row.created_at as string).toISOString() }))).toEqual([
      { id: music, taxonomy: 'topic', slug: 'music', name: 'MUSIC', parent_id: null, depth: 0, import_id: null, pending: false, created_at: at },
      { id: jazz, taxonomy: 'topic', slug: 'jazz', name: 'JAZZ', parent_id: music, depth: 1, import_id: null, pending: false, created_at: at },
      { id: live, taxonomy: 'tag', slug: 'live', name: 'LIVE', parent_id: null, depth: 0, import_id: null, pending: false, created_at: at },
      { id: open, taxonomy: 'topic', slug: 'open', name: 'OPEN', parent_id: music, depth: 1, import_id: 'open-import', pending: true, created_at: at },
      { id: done, taxonomy: 'topic', slug: 'done', name: 'DONE', parent_id: null, depth: 0, import_id: 'done-import', pending: false, created_at: at },
    ])
    expect(assignments).toEqual([[first, jazz], [first, live], [first, done], [binned, live], [waiting, live], [waiting, open]].map(([entity, term]) => ({ entity, term })))
    expect(await left()).toEqual([0, 0])
  })

  it('shows them where they were, and not those of an import that is not published', async () => {
    expect((await listTerms(terms, 'topic')).map(({ slug }) => slug)).toEqual(['done', 'music', 'jazz'])
    expect((await getEntry(db, null, { id: first }))?.terms.map(({ slug }) => slug)).toEqual(['done', 'live', 'jazz'])
    expect((await listEntries(db, null, { taxonomy: [{ taxonomy: 'topic', termIds: [jazz], operator: 'or' }] })).items.map(({ slug }) => slug)).toEqual(['first'])
    expect((await termsOf(terms, 'content', [binned, waiting])).get(waiting)!.map(({ slug }) => slug)).toEqual(['live'])
  })

  it('leaves versions that can come back', async () => {
    const back = async (n: number) => (await restoreRevision(db, system, first, id(n), { sanitize: (html) => html, mayAssign: () => true })).terms.map(({ slug }) => slug)
    expect(await back(32)).toEqual(['live'])
    expect(await back(31)).toEqual(['jazz'])
  })

  it('changes nothing the second time, also when an entry lost a term since', async () => {
    const before = await moved()
    expect(before.assignments).not.toContainEqual({ entity: first, term: live })
    await move()
    expect(await moved()).toEqual(before)
  })

  it('changes nothing when somebody made a term with the same address', async () => {
    await createTerm(terms, system, { taxonomy: 'tag', slug: 'new', name: 'New' })
    await oldTerm(id(7), 'tag', 'other')
    await oldTerm(id(8), 'tag', 'new')
    const before = await moved()
    await expect(move()).rejects.toThrow()
    expect(await moved()).toEqual(before)
    expect(await left()).toEqual([2, 0])
  })
})
