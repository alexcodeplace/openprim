import type { Executes } from '@openprim/db'
import { writeOnce } from '@openprim/db/one-write'
import { recordFields, type BlockDocument, type GroupedValues } from '@openprim/fields'
import { recordFieldsTransfer, type FieldsExportManifest } from '@openprim/fields/migrate'
import { assertCan, can, isPermissionDeniedError, type Actor } from '@openprim/util/actor'
import { sql, type SQL } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bothDatabases } from './d1-harness.js'
import { listRevisions, setEntryPassword, updateEntry } from './entries.js'
import {
  continueImport, exportContent, getImport, previewImport, publishImport, startImport, undoImport,
  type ContentArchive, type EntryPartsJob, type EntryPartsPreview, type EntryPartsTransfer, type EntryRecord,
} from './migrate.js'
import type { ContentPasswordAdapter } from './model.js'
import { registerContentTypes } from './register.js'
import { defineContentType } from './registry.js'
import { pushSchema } from './tables.js'
import { loadEntry, restoreEntryVersion, saveEntry, type EntryParts } from './with-fields.js'

// An app that keeps tags and stars for each page in tables of its own, with one value per page. It shares nothing with `@openprim/fields`.
type Tags = readonly string[]
interface Page { tags: Tags; stars: number }
interface PagesFile { pages: (EntryRecord & Page)[]; versions: (Page & { id: string; page: EntryRecord })[] }
interface Plan extends PagesFile { before?: (EntryRecord & Page)[] }

class PagesError extends Error {
  constructor(readonly code: 'changed' | 'other-operation' | 'file') { super(code) }
}

const TABLES = [
  sql`CREATE TABLE page_parts (type text NOT NULL, id text NOT NULL, tags text NOT NULL, stars integer NOT NULL, changes integer NOT NULL, PRIMARY KEY (type, id))`,
  sql`CREATE TABLE page_versions (id text PRIMARY KEY, type text NOT NULL, page text NOT NULL, tags text NOT NULL, stars integer NOT NULL)`,
  sql`CREATE TABLE page_operations (id text PRIMARY KEY, given text NOT NULL, kept text NOT NULL)`,
  sql`CREATE TABLE page_imports (id text PRIMARY KEY, state text NOT NULL, plan text NOT NULL)`,
]

const pageOf = ({ tags, stars }: { tags: string; stars: number }): Page => ({ tags: JSON.parse(tags) as Tags, stars: Number(stars) })
async function stored(db: Executes, { type, id }: EntryRecord): Promise<Page & { changes: number }> {
  const [row] = await db.execute<{ tags: string; stars: number; changes: number }>(sql`SELECT tags, stars, changes FROM page_parts WHERE type = ${type} AND id = ${id}`)
  return row ? { ...pageOf(row), changes: Number(row.changes) } : { tags: [], stars: 0, changes: 0 }
}
const versionsOf = (db: Executes, { type, id }: EntryRecord) =>
  db.execute<{ id: string; tags: string; stars: number }>(sql`SELECT id, tags, stars FROM page_versions WHERE type = ${type} AND page = ${id} ORDER BY id`)
const versionOf = (changes: number) => `changes ${changes}`
const unchanged = ({ type, id }: EntryRecord, changes: number) => sql`COALESCE((SELECT changes FROM page_parts WHERE type = ${type} AND id = ${id}), 0) = ${changes}`
const put = ({ type, id }: EntryRecord, { tags, stars }: Page, changes: number) => sql`INSERT INTO page_parts (type, id, tags, stars, changes)
  VALUES (${type}, ${id}, ${JSON.stringify(tags)}, ${stars}, ${changes}) ON CONFLICT (type, id) DO UPDATE SET tags = excluded.tags, stars = excluded.stars, changes = excluded.changes`
const keep = (id: string, page: EntryRecord, { tags, stars }: Page) =>
  sql`INSERT INTO page_versions (id, type, page, tags, stars) VALUES (${id}, ${page.type}, ${page.id}, ${JSON.stringify(tags)}, ${stars})`
const note = (operationId: string | undefined, given: readonly string[], kept: readonly string[] = []) => operationId === undefined ? []
  : [sql`INSERT INTO page_operations (id, given, kept) VALUES (${operationId}, ${given.join(' ')}, ${JSON.stringify(kept)})`]
async function noted(db: Executes, operationId: string | undefined) {
  const [row] = await db.execute<{ given: string; kept: string }>(sql`SELECT given, kept FROM page_operations WHERE id = ${operationId ?? ''}`)
  return row && { given: row.given.split(' '), kept: JSON.parse(row.kept) as string[] }
}

const pages: EntryParts<Tags, number> = {
  none: { fields: [], blocks: 0 },
  async read(db, _actor, record) {
    const { tags, stars, changes } = await stored(db, record)
    return { fields: tags, blocks: stars, version: versionOf(changes) }
  },
  async filled(db, _actor, record, { fields, blocks }, version) {
    const now = await stored(db, record)
    if (versionOf(now.changes) !== version) throw new PagesError('changed')
    return fields !== undefined && now.tags.length > 0 ? 'tags' : blocks !== undefined && now.stars > 0 ? 'stars' : undefined
  },
  async save(db, actor, record, { fields, blocks }, { version = versionOf(0), keepAs, operationId, repeated }) {
    const given = [...(fields === undefined ? [] : ['tags']), ...(blocks === undefined ? [] : ['stars'])]
    if (given.length > 0) assertCan(actor, 'pages.edit')
    await writeOnce(db, { lock: `page ${record.id}` }, async (reader) => {
      if (repeated) {
        const first = await noted(reader, operationId)
        if (given.some((part) => !first?.given.includes(part))) throw new PagesError('other-operation')
        return { checks: [], writes: [], result: undefined }
      }
      const now = await stored(reader, record)
      if (versionOf(now.changes) !== version) throw new PagesError('changed')
      const writes = [...(keepAs === undefined ? [] : [keep(keepAs, record, now)]), ...note(operationId, given)]
      if (given.length > 0) writes.push(put(record, { tags: fields ?? now.tags, stars: blocks ?? now.stars }, now.changes + 1))
      return { checks: [unchanged(record, now.changes)], writes, result: undefined }
    })
  },
  async restore(db, actor, record, { from, version, keepAs, operationId, repeated }) {
    return writeOnce(db, { lock: `page ${record.id}` }, async (reader) => {
      if (repeated) {
        const first = await noted(reader, operationId)
        if (!first?.given.includes('restored')) throw new PagesError('other-operation')
        return { checks: [], writes: [], result: first.kept }
      }
      const now = await stored(reader, record), then = (await versionsOf(reader, record)).find(({ id }) => id === from)
      if (versionOf(now.changes) !== version) throw new PagesError('changed')
      const next = then ? pageOf(then) : now
      // Stars are only for whoever may rate.
      const kept = next.stars !== now.stars && !can(actor, 'pages.rate') ? ['stars'] : []
      return {
        checks: [unchanged(record, now.changes)],
        writes: [keep(keepAs, record, now), put(record, kept.length > 0 ? { ...next, stars: now.stars } : next, now.changes + 1), ...note(operationId, ['restored'], kept)],
        result: kept,
      }
    })
  },
  problem: (error) => error instanceof PagesError && error.code !== 'file' ? error.code : undefined,
}

const importOf = async (db: Executes, id: string) => (await db.execute<{ state: EntryPartsJob['state']; plan: string }>(sql`SELECT state, plan FROM page_imports WHERE id = ${id}`))[0]
const planOf = async (db: Executes, id: string) => JSON.parse((await importOf(db, id))!.plan) as Plan
const become = (id: string, state: EntryPartsJob['state'], plan: Plan) => sql`UPDATE page_imports SET state = ${state}, plan = ${JSON.stringify(plan)} WHERE id = ${id}`

const moving: EntryPartsTransfer<PagesFile> = {
  maxRecords: 3,
  async export(db, actor, { records, revisions }) {
    const file: PagesFile = { pages: [], versions: [] }
    for (const { type, id } of records) {
      const { tags, stars, changes } = await stored(db, { type, id })
      if (changes > 0) file.pages.push({ type, id, tags, stars })
      if (revisions) file.versions.push(...(await versionsOf(db, { type, id })).map((version) => ({ id: version.id, page: { type, id }, ...pageOf(version) })))
    }
    return { file, complete: can(actor, 'pages.read') }
  },
  recordsIn(file) {
    if (!Array.isArray(file.pages) || !Array.isArray(file.versions)) throw new PagesError('file')
    return [...file.pages, ...file.versions.map(({ page }) => page)]
  },
  async preview(db, _actor, { file, onConflict, idHere }) {
    const conflicts: EntryPartsPreview['conflicts'][number][] = []
    for (const { type, id } of file.pages) {
      if (onConflict === 'refuse' && (await stored(db, { type, id: idHere('entry', id) ?? id })).changes > 0) conflicts.push({ section: 'pages', sourceKey: id, kind: 'exists' })
    }
    return { counts: { pages: file.pages.length }, conflicts }
  },
  async start(db, _actor, { id, file, keep: staying = [], replace = [], idHere }) {
    const here = (record: EntryRecord): EntryRecord => ({ type: record.type, id: idHere('entry', record.id) ?? record.id })
    const stays = (record: EntryRecord) => staying.some((one) => one.id === record.id)
    const plan: Plan = {
      pages: file.pages.map((page) => ({ ...page, ...here(page) })).filter((page) => !stays(page)),
      versions: file.versions.map((version) => ({ ...version, id: idHere('revision', version.id) ?? version.id, page: here(version.page) })).filter(({ page }) => !stays(page)),
    }
    for (const record of replace) if (!plan.pages.some((page) => page.id === record.id)) plan.pages.push({ ...record, tags: [], stars: 0 })
    await writeOnce(db, {}, async () => ({ checks: [], writes: [sql`INSERT INTO page_imports (id, state, plan) VALUES (${id}, 'applying', ${JSON.stringify(plan)})`], result: undefined }))
    return { state: 'applying' }
  },
  async continue(db, _actor, { id }) {
    await writeOnce(db, {}, async (reader) => ({ checks: [], writes: [become(id, 'staged', await planOf(reader, id))], result: undefined }))
    return { state: 'staged' }
  },
  async publish(db, _actor, { id }) {
    await writeOnce(db, {}, async (reader) => {
      const plan = await planOf(reader, id), before: (EntryRecord & Page)[] = [], writes: SQL[] = plan.versions.map((version) => keep(version.id, version.page, version))
      for (const page of plan.pages) {
        const { changes, ...now } = await stored(reader, page)
        before.push({ type: page.type, id: page.id, ...now })
        writes.push(put(page, page, changes + 1))
      }
      return { checks: [], writes: [...writes, become(id, 'published', { ...plan, before })], result: undefined }
    })
    return { state: 'published' }
  },
  async undo(db, _actor, { id }) {
    await writeOnce(db, {}, async (reader) => {
      const plan = await planOf(reader, id), writes: SQL[] = []
      if (plan.before) for (const { id: version } of plan.versions) writes.push(sql`DELETE FROM page_versions WHERE id = ${version}`)
      for (const page of plan.before ?? []) writes.push(put(page, page, (await stored(reader, page)).changes + 1))
      return { checks: [], writes: [...writes, become(id, 'undone', plan)], result: undefined }
    })
    return { state: 'undone' }
  },
  async get(db, _actor, { id }) {
    const found = await importOf(db, id)
    return found ? { state: found.state } : null
  },
}

const types = [
  defineContentType({ key: 'page', name: 'Page', public: true }),
  defineContentType({ key: 'memo', name: 'Memo', public: true, supports: ['editor'] }), // has no versions
]
const rights = [...types.flatMap(({ capabilities }) => Object.values(capabilities)), 'pages.edit', 'pages.read', 'content.export', 'content.import']
const editor: Actor = { userId: 'editor', capabilities: rights }, rater: Actor = { userId: 'editor', capabilities: [...rights, 'pages.rate'] }
const without = (right: string): Actor => ({ userId: 'editor', capabilities: rights.filter((one) => one !== right) })
const sanitize = (html: string) => html
const options = { sanitize, fields: pages, recordType: 'page' }
const stale = { name: 'ContentLifecycleError', code: 'stale-version' }, reused = { name: 'ContentLifecycleError', code: 'operation-conflict' }
const passwords: ContentPasswordAdapter = {
  hash: async (password) => ({ credential: `hashed ${password}`, version: 'v1' }), verify: async () => true, issueProof: async () => 'proof', verifyProof: async () => true,
}
let count = 0

it('takes the makers of @openprim/fields, with their types and without', () => {
  const parts: EntryParts<GroupedValues, BlockDocument> = recordFields(), opaque: EntryParts = parts
  const transfer: EntryPartsTransfer<FieldsExportManifest> = recordFieldsTransfer({ authorization: { assert: () => undefined, assertDefinitionMigration: () => ({ policyVersion: 'v1' }) } })
  const anyFile: EntryPartsTransfer = transfer
  expect(opaque.none).toEqual({ fields: {}, blocks: { version: 1, roots: [] } })
  expect(anyFile.maxRecords).toBe(10_000)
})

describe.each(await bothDatabases())('an entry with values that the app keeps itself on %s', (database, { db, other, stop }) => {
  beforeAll(async () => {
    await pushSchema(db)
    for (const table of TABLES) await db.execute(table)
    await registerContentTypes(db, types)
  })
  afterAll(() => stop())
  const start = (more: object = {}) => saveEntry(db, editor, null, { type: 'page', slug: `page-${++count}`, title: 'One', body: '', fields: ['red', 'oak'], blocks: 4, ...more }, options)
  const versions = async (id: string) => (await listRevisions(db, editor, id)).items

  it('saves values of any shape, and loads what it saved', async () => {
    const saved = await start(), { id } = saved.entry
    expect(saved).toMatchObject({ entry: { title: 'One' }, fields: ['red', 'oak'], blocks: 4, version: `${saved.entry.updatedAt.toISOString()} changes 1` })
    expect(await loadEntry(db, editor, id, options)).toEqual(saved)
    expect(await stored(db, { type: 'page', id })).toMatchObject({ stars: 4 })
    expect(await start({ fields: undefined, blocks: undefined })).toMatchObject({ fields: [], blocks: 0 })

    // Nothing but a zero is a change, too, and gets a version.
    const none = await saveEntry(db, editor, id, { blocks: 0 }, { ...options, version: saved.version })
    expect(none).toMatchObject({ fields: ['red', 'oak'], blocks: 0 })
    expect(await versions(id)).toHaveLength(1)
  })

  it('saves all of it or nothing', async () => {
    const { entry: { id }, ...before } = await start()
    const change = (actor: Actor, more: object = {}) => saveEntry(db, actor, id, { title: 'Two', fields: ['blue'] }, { ...options, version: before.version, ...more })
    await expect(change(without('pages.edit'))).rejects.toSatisfy(isPermissionDeniedError)
    await expect(change(editor, { onChange: () => [sql`INSERT INTO no_such_table VALUES (1)`] })).rejects.toThrow()
    expect(await loadEntry(db, editor, id, options)).toMatchObject({ entry: { title: 'One' }, ...before })
    expect([...await versions(id), ...await versionsOf(db, { type: 'page', id })]).toEqual([])
  })

  it('tells what somebody else saved in the meantime', async () => {
    const { entry: { id }, version } = await start()
    const change = (title: string, client = db) => saveEntry(client, editor, id, { title, fields: [title] }, { ...options, version })
    const both = await Promise.allSettled([change('Left'), change('Right', other)])
    expect(both.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(both.find(({ status }) => status === 'rejected')).toMatchObject({ reason: stale })
    const now = (await loadEntry(db, editor, id, options))!
    expect(now.fields).toEqual([now.entry.title])

    await db.execute(sql`UPDATE page_parts SET changes = changes + 1 WHERE id = ${id}`)
    await expect(saveEntry(db, editor, id, { title: 'Third' }, { ...options, version: now.version })).rejects.toMatchObject(stale)
    for (const wrong of ['changes 2', now.entry.updatedAt.toISOString()]) {
      await expect(saveEntry(db, editor, id, { title: 'Third' }, { ...options, version: wrong })).rejects.toMatchObject({ code: 'validation', field: 'version' })
    }
  })

  it('does nothing the second time, and refuses another change with the same id', async () => {
    const input = { type: 'page', slug: `page-${++count}`, title: 'One', body: '', fields: ['red'] }, making = { ...options, operationId: crypto.randomUUID() }
    const made = await saveEntry(db, editor, null, input, making), { id } = made.entry
    expect(await saveEntry(db, editor, null, input, making)).toEqual(made)
    await expect(saveEntry(db, editor, null, { ...input, blocks: 0 }, making)).rejects.toMatchObject(reused)

    const once = { ...options, version: made.version, operationId: crypto.randomUUID() }, changed = await saveEntry(db, editor, id, { title: 'Two', blocks: 5 }, once)
    expect(await saveEntry(db, editor, id, { title: 'Two', blocks: 5 }, once)).toEqual(changed)
    await expect(saveEntry(db, editor, id, { title: 'Two', fields: ['late'], blocks: 5 }, once)).rejects.toMatchObject(reused)
    expect(await loadEntry(db, editor, id, options)).toEqual(changed)
    expect(await versions(id)).toHaveLength(1)
  })

  // D1 refuses the second one, because it has no locks to wait for.
  it.runIf(database === 'PostgreSQL')('makes one entry of two calls with the same id at the same moment', async () => {
    const input = { type: 'page', slug: `page-${++count}`, title: 'One', body: '', fields: ['red'] }, making = { ...options, operationId: crypto.randomUUID() }
    const [one, two] = await Promise.all([db, other].map((client) => saveEntry(client, editor, null, input, making)))
    expect(two).toEqual(one)
    expect(await stored(db, { type: 'page', id: one!.entry.id })).toMatchObject({ changes: 1 })
  })

  it('goes back to a version, and names what this person may not change', async () => {
    const first = await start(), { id } = first.entry
    const second = await saveEntry(db, editor, id, { title: 'Two', fields: ['blue'], blocks: 5 }, { ...options, version: first.version }), [old] = await versions(id)
    const once = { ...options, version: second.version, operationId: crypto.randomUUID() }, back = await restoreEntryVersion(db, editor, id, old!.id, once)
    expect(back).toMatchObject({ entry: { title: 'One' }, fields: ['red', 'oak'], blocks: 5, kept: ['stars'] })
    expect(await restoreEntryVersion(db, editor, id, old!.id, once)).toEqual(back)
    await expect(restoreEntryVersion(db, editor, id, old!.id, { ...options, version: second.version })).rejects.toMatchObject(stale)
    const all = await restoreEntryVersion(db, rater, id, old!.id, { ...options, version: back.version })
    expect(all).toMatchObject({ fields: ['red', 'oak'], blocks: 4 })
    expect(all).not.toHaveProperty('kept')

    const latest = (await versions(id)).find(({ title }) => title === 'Two')!
    expect(await restoreEntryVersion(db, rater, id, latest.id, { ...options, version: all.version })).toMatchObject({ entry: { title: 'Two' }, fields: ['blue'], blocks: 5 })
  })

  it('leaves the values alone when a version was made without them', async () => {
    const { entry: { id, updatedAt } } = await start()
    await updateEntry(db, editor, id, { title: 'Two' }, { sanitize, version: updatedAt })
    const [old] = await versions(id), { version } = (await loadEntry(db, editor, id, options))!
    expect(await restoreEntryVersion(db, editor, id, old!.id, { ...options, version })).toMatchObject({ entry: { title: 'One' }, fields: ['red', 'oak'], blocks: 4 })
  })

  it('keeps no versions for a type that has none', async () => {
    const memo = await start({ type: 'memo', title: '' }), { id } = memo.entry
    const changed = await saveEntry(db, editor, id, { blocks: 1 }, { ...options, version: memo.version })
    expect(changed).toMatchObject({ fields: ['red', 'oak'], blocks: 1 })
    expect(await versionsOf(db, { type: 'page', id })).toHaveLength(0)
    await expect(saveEntry(db, editor, id, { blocks: 2 }, { ...options, version: memo.version })).rejects.toMatchObject(stale)
  })

  it('shows nothing behind a password, and lets somebody fill in only what is empty', async () => {
    const { entry: { id } } = await start({ body: 'Secret', blocks: undefined }), writer = without('page.readProtected')
    await setEntryPassword(db, editor, id, 'open', { passwords })
    const seen = (await loadEntry(db, writer, id, options))!, change = { ...options, version: seen.version }
    expect(seen).toMatchObject({ entry: { title: 'One', body: '' }, fields: [], blocks: 0, textHidden: true })
    await expect(saveEntry(db, writer, id, { fields: ['mine'] }, change)).rejects.toMatchObject({ code: 'text-hidden', field: 'tags' })
    expect(await saveEntry(db, writer, id, { blocks: 3 }, change)).toMatchObject({ fields: [], blocks: 0, textHidden: true })
    expect(await loadEntry(db, editor, id, options)).toMatchObject({ entry: { body: 'Secret' }, fields: ['red', 'oak'], blocks: 3 })
  })

  it('names the option `fields` when it is missing, before it reads or writes anything', async () => {
    const id = crypto.randomUUID(), slug = `page-${++count}`, old = { sanitize, version: 'any' } as never
    for (const call of [
      () => loadEntry(db, editor, id, undefined as never), () => loadEntry(db, editor, id, old), () => saveEntry(db, editor, id, { title: 'Two' }, old),
      () => saveEntry(db, editor, null, { type: 'page', slug, title: 'One', body: '' }, old), () => restoreEntryVersion(db, editor, id, id, old),
    ]) await expect(call()).rejects.toSatisfy((error) => error instanceof TypeError && error.message.includes('`fields`'))
    expect(await db.execute(sql`SELECT id FROM content_entries WHERE slug = ${slug}`)).toHaveLength(0)
  })

  it('refuses the options that belong to what makes `fields`, because they would do nothing here', async () => {
    const saved = await start(), { id } = saved.entry, slug = `page-${++count}`
    for (const name of ['mayLink', 'media', 'fieldTypes', 'cloneResolver', 'codeBlocks', 'blockPolicy']) {
      const old = { ...options, version: saved.version, ...({ [name]: {} } as object) }
      for (const call of [
        () => loadEntry(db, editor, id, old), () => saveEntry(db, editor, id, { title: 'Two' }, old),
        () => saveEntry(db, editor, null, { type: 'page', slug, title: 'One', body: '' }, old), () => restoreEntryVersion(db, editor, id, id, old),
      ]) await expect(call(), name).rejects.toSatisfy((error) => error instanceof TypeError && error.message.includes(`\`${name}\``) && error.message.includes(`recordFields({ ${name} })`))
    }
    expect(await db.execute(sql`SELECT id FROM content_entries WHERE slug = ${slug}`)).toHaveLength(0)
    const without = { ...options, mayLink: undefined }
    expect(await loadEntry(db, editor, id, without)).toEqual(saved)
  })
})

const targets = await bothDatabases()
describe.each((await bothDatabases()).map(([name, from], index) => [name, from, targets[index]![1]] as const))('moving entries with values that the app keeps itself on %s', (_name, from, to) => {
  let id = ''
  const taking = { sanitize, fields: moving, recordType: 'page' }
  beforeAll(async () => {
    for (const { db } of [from, to]) {
      await pushSchema(db)
      for (const table of TABLES) await db.execute(table)
      await registerContentTypes(db, types)
    }
    const first = await saveEntry(from.db, editor, null, { type: 'page', slug: 'home', title: 'One', body: '', fields: ['red'], blocks: 1 }, options)
    id = first.entry.id
    await saveEntry(from.db, editor, id, { title: 'Two', fields: ['blue'], blocks: 2 }, { ...options, version: first.version })
  })
  afterAll(async () => { for (const { stop } of [from, to]) await stop() })

  const read = async (): Promise<ContentArchive<PagesFile>> => JSON.parse(JSON.stringify(await exportContent(from.db, editor, { types: ['page'], revisions: true, fields: moving, recordType: 'page' })))
  const stage = async (file: ContentArchive, onConflict: 'refuse' | 'keep' | 'replace') => {
    let job = await startImport(to.db, editor, file, { ...taking, onConflict })
    while (job.state === 'applying') job = await continueImport(to.db, editor, job.id, file, taking)
    expect(job.state).toBe('staged')
    return job.id
  }

  it('brings the values with the entries and their versions, and takes them back', async () => {
    const file = await read()
    expect(file.fields).toMatchObject({ pages: [{ type: 'page', id, tags: ['blue'], stars: 2 }], versions: [{ page: { type: 'page', id }, tags: ['red'], stars: 1 }] })
    expect(await previewImport(to.db, editor, file, taking)).toMatchObject({ conflicts: [], fields: { counts: { pages: 1 }, conflicts: [] } })
    const job = await stage(file, 'refuse')
    expect(await getImport(to.db, editor, job, taking)).toEqual({ id: job, state: 'staged' })
    expect(await stored(to.db, { type: 'page', id })).toMatchObject({ changes: 0 })

    await expect(publishImport(to.db, editor, job, { ...taking, onChange: () => [sql`INSERT INTO no_such_table VALUES (1)`] })).rejects.toThrow()
    expect(await stored(to.db, { type: 'page', id })).toMatchObject({ changes: 0 })
    expect(await publishImport(to.db, editor, job, taking)).toEqual({ id: job, state: 'published' })
    expect(await loadEntry(to.db, editor, id, options)).toMatchObject({ entry: { title: 'Two' }, fields: ['blue'], blocks: 2 })
    expect(await undoImport(to.db, editor, job, taking)).toEqual({ id: job, state: 'undone' })
    expect(await stored(to.db, { type: 'page', id })).toMatchObject({ tags: [], stars: 0 })

    await publishImport(to.db, editor, await stage(file, 'refuse'), taking)
    const [old] = (await listRevisions(to.db, editor, id)).items, { version } = (await loadEntry(to.db, editor, id, options))!
    expect(await restoreEntryVersion(to.db, rater, id, old!.id, { ...options, version })).toMatchObject({ entry: { title: 'One' }, fields: ['red'], blocks: 1 })
  }, 90_000)

  it('finds the entry that is here under another id, and keeps or replaces what it has', async () => {
    const theirs = await saveEntry(from.db, editor, null, { type: 'page', slug: 'about', title: 'Theirs', body: '' }, options)
    const mine = await saveEntry(to.db, editor, null, { type: 'page', slug: 'about', title: 'Mine', body: '', fields: ['mine'], blocks: 3 }, options)
    const whole = await read(), own = theirs.entry.id
    const file: ContentArchive<PagesFile> = { ...whole, revisions: [], entries: whole.entries.filter((entry) => entry.id === own), fields: { pages: [{ type: 'page', id: own, tags: ['theirs'], stars: 5 }], versions: [] } }
    // The one from the test before is here already, too.
    expect((await previewImport(to.db, editor, whole, taking)).fields).toEqual({ counts: { pages: 1 }, conflicts: [{ section: 'pages', sourceKey: id, kind: 'exists' }] })

    await publishImport(to.db, editor, await stage(file, 'keep'), taking)
    expect(await loadEntry(to.db, editor, mine.entry.id, options)).toEqual(mine)
    await publishImport(to.db, editor, await stage(file, 'replace'), taking)
    expect(await loadEntry(to.db, editor, mine.entry.id, options)).toMatchObject({ entry: { title: 'Theirs', createdAt: mine.entry.createdAt }, fields: ['theirs'], blocks: 5 })
    await publishImport(to.db, editor, await stage({ ...file, fields: { pages: [], versions: [] } }, 'replace'), taking)
    expect(await loadEntry(to.db, editor, mine.entry.id, options)).toMatchObject({ fields: [], blocks: 0 })
    expect(await stored(to.db, { type: 'page', id: own })).toMatchObject({ changes: 0 })
  }, 90_000)

  it('refuses values of something that is not in the file, and a file that this person may not make', async () => {
    const file = await read(), [page] = file.fields!.pages, total = async () => (await to.db.execute(sql`SELECT import_id FROM content_import_journal`)).length, before = await total()
    const others = { pages: [{ ...page!, id: crypto.randomUUID() }], versions: [] }, product = { pages: [{ ...page!, type: 'product' }], versions: [] }
    const version = { pages: [], versions: [{ id: 'v1', page: { type: 'page', id: 'other' }, tags: [], stars: 0 }] }
    for (const fields of [others, product, version]) {
      const refused = { name: 'ContentImportError', code: 'validation', field: 'fields' }
      await expect(startImport(to.db, editor, { ...file, fields }, { ...taking, onConflict: 'replace' })).rejects.toMatchObject(refused)
      await expect(previewImport(to.db, editor, { ...file, fields }, taking)).rejects.toMatchObject(refused)
    }
    expect(await total()).toBe(before)
    await expect(exportContent(from.db, without('pages.read'), { fields: moving, recordType: 'page' })).rejects.toMatchObject({ name: 'ContentMigrateError', code: 'forbidden' })
  }, 90_000)

  it('takes no more entries into one file than the app allows', async () => {
    for (let more = 0; more < 4; more++) await saveEntry(from.db, editor, null, { type: 'memo', slug: `memo-${more}`, title: '', body: '' }, options)
    await expect(exportContent(from.db, editor, { types: ['memo'], fields: moving, recordType: 'page' })).rejects.toMatchObject({ code: 'too-large', detail: expect.stringContaining('at most 3 entries') })
  }, 90_000)
})
