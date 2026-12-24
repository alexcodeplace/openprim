/**
 * What an editor and an administrator do with content, through the package exports and on D1.
 */
import { sql } from 'drizzle-orm'
import { Miniflare } from 'miniflare'
import { afterEach, expect, it } from 'vitest'
import type { Executes } from '@openprim/db'
import { d1 } from '@openprim/db/d1'
import { writeOnce } from '@openprim/db/one-write'
import {
  applyContentTypeChange, compileContentRoutes, createContentType, createEntry, defineContentType, generateContentSchema, getEntry, previewContentTypeChange, pushSchema,
  registerContentTypes, resolveContentStatuses, resolveContentType, updateEntry, type Actor, type ContentDb,
} from '@openprim/content'
import { loadEntry, saveEntry, type EntryParts } from '@openprim/content/fields'
import { continueImport, exportContent, previewImport, publishImport, startImport, undoImport, type ContentArchive } from '@openprim/content/migrate'

const book = defineContentType({ key: 'book', name: 'Book', public: true, hierarchical: true, hasArchive: true, rewrite: { slug: 'books', feeds: true, pages: true }, statusKeys: ['draft', 'published'] })
const admin: Actor = { userId: 'admin', capabilities: Object.values(book.capabilities) }
const authorization = { assert: async () => ({ policyVersion: 'policy-1' }) }
const sanitize = (html: string) => html

const stops: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(stops.splice(0).map((stop) => stop())) })
async function database(types = [book]) {
  const worker = new Miniflare({ modules: true, script: 'export default { fetch() { return new Response() } }', d1Databases: ['DB'] })
  stops.push(() => worker.dispose())
  const client = d1(await worker.getD1Database('DB') as never)
  const db = client as unknown as ContentDb
  await pushSchema(db)
  if (types.length > 0) await registerContentTypes(db, types)
  return { db }
}

it('gives a type its addresses and its API description', async () => {
  const { db } = await database()
  const type = await resolveContentType(db, 'book')
  const routes = compileContentRoutes([type])
  expect(routes.match(new URL('https://consumer.test/books/page/2'))).toEqual({ kind: 'archive', typeKey: 'book', page: 2 })
  expect(routes.match(new URL('https://consumer.test/books/parent/child'))).toEqual({ kind: 'single', typeKey: 'book', pathSegments: ['parent', 'child'] })

  const schema = await generateContentSchema({ types: [type], statuses: await resolveContentStatuses(db), taxonomies: [] })
  expect(schema.version).toMatch(/^[0-9a-f]{64}$/)
  expect(schema.operations).toContainEqual(expect.objectContaining({ typeKey: 'book', key: 'create' }))
})

it('changes a type that an administrator made, after showing what that would do', async () => {
  const { db } = await database([])
  await registerContentTypes(db, []) // only the statuses
  const { origin: _origin, ...definition } = book
  await createContentType(db, admin, { definition, operationId: 'create' }, { authorization })
  const strategies = [{ kind: 'reject' }] as const
  const { token, affectedCounts } = await previewContentTypeChange(db, admin, { key: 'book', expectedVersion: 1, patch: { description: 'On paper' }, strategies }, { authorization })
  expect(affectedCounts).toMatchObject({ entries: 0 })
  await applyContentTypeChange(db, admin, { impactToken: token, operationId: 'change', strategies }, { authorization })
  expect(await resolveContentType(db, 'book')).toMatchObject({ description: 'On paper', revision: 2 })
})

it('moves an entry with its history to another site, and takes it back', async () => {
  const from = await database(), to = await database([])
  const mover: Actor = { ...admin, capabilities: [...admin.capabilities, 'content.export', 'content.import'] }
  const entry = await createEntry(from.db, admin, { type: 'book', slug: 'first-book', title: 'First', body: 'Body' }, { sanitize })
  await updateEntry(from.db, admin, entry.id, { title: 'First book' }, { sanitize })
  const file = JSON.parse(JSON.stringify(await exportContent(from.db, mover, { types: ['book'], revisions: true }))) as ContentArchive
  await expect(previewImport(to.db, mover, { ...file, credentials: { password: 'x' } } as ContentArchive)).rejects.toMatchObject({ code: 'validation' })

  const { db } = to, options = { sanitize }, there = () => getEntry(db, admin, { type: 'book', slug: 'first-book' })
  expect(await previewImport(db, mover, file, options)).toMatchObject({ conflicts: [], counts: { entries: 1, revisions: 1 } })
  let job = await startImport(db, mover, file, options)
  while (job.state === 'applying') job = await continueImport(db, mover, job.id, file, options)
  expect([job.state, await there()]).toEqual(['staged', null])

  const failing = { ...options, onChange: () => [sql`INSERT INTO no_such_table VALUES (1)`] }
  await expect(publishImport(db, mover, job.id, failing)).rejects.toThrow()
  expect(await there()).toBeNull()
  expect(await publishImport(db, mover, job.id, options)).toMatchObject({ state: 'published' })
  expect(await there()).toMatchObject({ id: entry.id, title: 'First book' })
  expect(await undoImport(db, mover, job.id, options)).toMatchObject({ state: 'undone' })
  expect(await there()).toBeNull()
}, 30_000)

const shelfOf = async (db: Executes, id: string) => (await db.execute<{ shelf: string; changes: number }>(sql`SELECT shelf, changes FROM shelves WHERE book = ${id}`))[0] ?? { shelf: '', changes: 0 }
/** One value per book in a table of the app, without older versions. */
const shelves: EntryParts<string, null> = {
  none: { fields: '', blocks: null },
  async read(db, _actor, { id }) {
    const { shelf, changes } = await shelfOf(db, id)
    return { fields: shelf, blocks: null, version: String(changes) }
  },
  async filled(db, _actor, { id }, { fields }) {
    return fields !== undefined && (await shelfOf(db, id)).shelf !== '' ? 'shelf' : undefined
  },
  async save(db, _actor, { id }, { fields }, { version = '0' }) {
    await writeOnce(db, {}, async (reader) => {
      const { changes } = await shelfOf(reader, id)
      if (String(changes) !== version) throw new RangeError('moved')
      return {
        checks: [sql`COALESCE((SELECT changes FROM shelves WHERE book = ${id}), 0) = ${changes}`],
        writes: fields === undefined ? [] : [sql`INSERT INTO shelves (book, shelf, changes) VALUES (${id}, ${fields}, 1) ON CONFLICT (book) DO UPDATE SET shelf = excluded.shelf, changes = shelves.changes + 1`],
        result: undefined,
      }
    })
  },
  restore: async () => [],
  problem: (error) => error instanceof RangeError ? 'changed' : undefined,
}

it('saves a value of the app itself together with the entry, or neither', async () => {
  const { db } = await database(), options = { sanitize, fields: shelves }, own: Executes = db
  await own.execute(sql`CREATE TABLE shelves (book text PRIMARY KEY, shelf text NOT NULL, changes integer NOT NULL)`)
  const first = await saveEntry(db, admin, null, { type: 'book', slug: 'on-a-shelf', title: 'First', body: '', fields: 'A1' }, options), { id } = first.entry
  expect(await loadEntry(db, admin, id, options)).toEqual(first)

  const failing = { ...options, version: first.version, onChange: () => [sql`INSERT INTO no_such_table VALUES (1)`] }
  await expect(saveEntry(db, admin, id, { title: 'Second', fields: 'B2' }, failing)).rejects.toThrow()
  expect(await loadEntry(db, admin, id, options)).toEqual(first)
  expect(await saveEntry(db, admin, id, { title: 'Second', fields: 'B2' }, { ...options, version: first.version })).toMatchObject({ entry: { title: 'Second' }, fields: 'B2' })
  await expect(saveEntry(db, admin, id, { fields: 'C3' }, { ...options, version: first.version })).rejects.toMatchObject({ code: 'stale-version' })
})
