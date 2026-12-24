import { sql } from 'drizzle-orm'
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { system, type Actor } from '@openprim/util/actor'
import { bothDatabases } from './d1-harness.js'
import { createEntry, getEntry, getRevision, listEntries, listRevisions, openEntry, publish, publishDue, remove, restore, restoreRevision, schedule, setEntryPassword, setStatus, trash, unpublish, updateEntry, type ContentChange, createAutosave, getAutosave } from './entries.js'
import { exportContent } from './migrate.js'
import { moveOldContent } from './move-old-content.js'
import type { ContentPasswordAdapter } from './model.js'
import { registerContentTypes, saveDefinitions } from './register.js'
import { defineContentType, resolveContentType } from './registry.js'
import { readRows } from './rows.js'
import { contentSchema } from './schema.js'
import { defaultContentStatuses, normalizeContentStatusDefinition } from './status.js'
import { pushSchema } from './tables.js'

const article = { key: 'article', name: 'Article', plural: 'Articles', public: true, taxonomies: ['tag'] }
const page = { key: 'page', name: 'Page', public: true, hierarchical: true }
const review = { key: 'review', label: 'In review', published: false, internal: false, excludeFromSearch: true, publiclyQueryable: false,
  showInAdminAll: true, showInAdminStatusFilter: true, dateLabel: 'lastModified', transitionInput: 'none' } as const
const rights = (...names: string[]) => ['article', 'page'].flatMap((type) => names.map((name) => `${type}.${name}`))
const editor: Actor = { userId: 'editor', capabilities: rights('create', 'read', 'readPrivate', 'readProtected', 'editOwn', 'editOthers', 'editPrivate', 'editPublished', 'publish', 'manageTerms', 'deleteOwn', 'deleteOthers', 'deletePublished') }
const writer: Actor = { userId: 'writer', capabilities: rights('create', 'read', 'editOwn', 'deleteOwn') }
const customer: Actor = { userId: 'customer', capabilities: [] }
const options = { sanitize: (html: string) => html.replace(/<script>.*?<\/script>/g, '') }
const passwords: ContentPasswordAdapter = {
  hash: async (password) => ({ credential: `hashed ${password}`, version: crypto.randomUUID() }),
  verify: async (password, credential) => credential === `hashed ${password}`,
  issueProof: async (id, version) => `${id} ${version}`,
  verifyProof: async (id, version, proof) => proof === `${id} ${version}`,
}
const later = () => new Date(Date.now() + 86_400_000)
let count = 0
const slug = () => `entry-${++count}`

describe.each(await bothDatabases())('entries on %s', (database, { db, other, stop }) => {
  beforeAll(async () => {
    await pushSchema(db)
    await pushSchema(db) // can run again
    await registerContentTypes(db, [article, page], { statuses: [...defaultContentStatuses(), review] })
  })
  afterAll(() => stop())
  const draft = (actor = editor, more: object = {}) => createEntry(db, actor, { type: 'article', slug: slug(), title: 'Hello', body: '<p>Hi</p>', ...more }, options)
  const denied = { name: 'ContentLifecycleError', code: 'access-denied' }

  it('has every table and column of the schema', async () => {
    for (const table of Object.values(contentSchema) as PgTable[]) {
      const { name, columns } = getTableConfig(table)
      await db.execute(sql`SELECT ${sql.join(columns.map((column) => sql.identifier(column.name)), sql`, `)} FROM ${sql.identifier(name)} LIMIT 1`)
    }
  })

  it('goes from a draft to the public and back', async () => {
    const entry = await draft(editor, { body: '<p>Hi</p><script>bad()</script>' })
    expect(entry).toMatchObject({ status: 'draft', author: 'editor', body: '<p>Hi</p>', publishedAt: null })
    const at = { type: 'article', slug: entry.slug }
    expect(await getEntry(db, null, at)).toBeNull()
    expect((await getEntry(db, editor, at))?.id).toBe(entry.id)

    expect(await publish(db, editor, entry.id)).toMatchObject({ status: 'published', publishedAt: expect.any(Date) })
    for (const actor of [null, customer]) expect((await getEntry(db, actor, at))?.title).toBe('Hello')

    expect(await unpublish(db, editor, entry.id)).toMatchObject({ status: 'draft', publishedAt: null })
    expect(await getEntry(db, null, { id: entry.id })).toBeNull()

    expect((await trash(db, editor, entry.id)).status).toBe('trashed')
    expect((await restore(db, editor, entry.id)).status).toBe('draft')
    expect((await restore(db, editor, entry.id)).status).toBe('draft') // nothing to do

    await remove(db, editor, entry.id)
    expect(await getEntry(db, editor, { id: entry.id })).toBeNull()
  })

  it('asks for the right of the type, and nobody has one by default', async () => {
    await expect(draft(customer)).rejects.toMatchObject(denied)
    const entry = await draft(writer)
    await expect(publish(db, writer, entry.id)).rejects.toMatchObject(denied)
    await expect(updateEntry(db, customer, entry.id, { title: 'Mine' }, options)).rejects.toMatchObject(denied)
    await expect(remove(db, customer, entry.id)).rejects.toMatchObject(denied)
    await expect(remove(db, customer, 'not-an-id')).rejects.toMatchObject(denied)
    expect((await updateEntry(db, writer, entry.id, { title: 'Mine' }, options)).title).toBe('Mine')
    await publish(db, editor, entry.id)
    await expect(unpublish(db, writer, entry.id)).rejects.toMatchObject(denied)
    await expect(restore(db, writer, entry.id)).rejects.toMatchObject(denied)
  })

  it('does not overwrite what somebody else saved', async () => {
    const entry = await draft()
    const saved = await updateEntry(db, editor, entry.id, { title: 'Second' }, { ...options, version: entry.updatedAt })
    expect(saved).toMatchObject({ title: 'Second', body: '<p>Hi</p>' })
    await expect(updateEntry(db, editor, entry.id, { title: 'Late' }, { ...options, version: entry.updatedAt })).rejects.toMatchObject({ code: 'stale-version' })
    await expect(publish(db, editor, entry.id, { version: entry.updatedAt })).rejects.toMatchObject({ code: 'stale-version' })
    expect((await updateEntry(db, editor, entry.id, { title: 'Third' }, options)).title).toBe('Third')
  })

  it('does a repeated change once', async () => {
    const input = { type: 'article', slug: slug(), title: 'Once', body: '' }
    const first = await createEntry(db, editor, input, { ...options, operationId: `create ${input.slug}` })
    expect((await createEntry(db, editor, input, { ...options, operationId: `create ${input.slug}` })).id).toBe(first.id)

    await publish(db, editor, first.id, { operationId: `publish ${input.slug}` })
    await unpublish(db, editor, first.id)
    expect((await publish(db, editor, first.id, { operationId: `publish ${input.slug}` })).status).toBe('draft')

    await remove(db, editor, first.id, { operationId: `remove ${input.slug}` })
    await remove(db, editor, first.id, { operationId: `remove ${input.slug}` })
  })

  it('gives two calls with one id at the same moment the same entry', async () => {
    const input = { type: 'article', slug: slug(), title: 'Double click', body: '' }, twice = { ...options, operationId: `double ${count}` }
    const [first, second] = await Promise.all([createEntry(db, editor, input, twice), createEntry(other, editor, input, twice)])
    expect(second!.id).toBe(first!.id)
  })

  it('says when an address is taken', async () => {
    const [a, b] = [await draft(), await draft()]
    await expect(draft(editor, { slug: a.slug })).rejects.toMatchObject({ code: 'conflict', field: 'slug' })
    await expect(updateEntry(db, editor, b.id, { slug: a.slug }, options)).rejects.toMatchObject({ code: 'conflict', field: 'slug' })
  })

  it('publishes at a time', async () => {
    const entry = await draft(), at = later()
    for (const odd of [new Date(0), new Date('+012026-01-01T00:00:00.000Z')]) await expect(schedule(db, editor, entry.id, odd)).rejects.toMatchObject({ code: 'validation' })
    await expect(publish(db, editor, entry.id, { at })).rejects.toMatchObject({ code: 'validation' })
    expect(await schedule(db, editor, entry.id, at)).toMatchObject({ status: 'scheduled', publishedAt: at })
    const evenLater = new Date(at.getTime() + 1000)
    expect((await schedule(db, editor, entry.id, evenLater)).publishedAt).toEqual(evenLater)

    expect(await publishDue(db, { now: at })).toBe(0)
    const changes: ContentChange[] = []
    expect(await publishDue(db, { now: new Date(evenLater.getTime() + 1), onChange: (change) => { changes.push(change); return [] } })).toBe(1)
    expect(changes).toMatchObject([{ action: 'entry.published', type: 'article', id: entry.id, userId: null, after: { status: 'published' } }])
    expect(await getEntry(db, null, { id: entry.id })).toMatchObject({ status: 'published', publishedAt: evenLater })
    expect(await publishDue(db, { now: new Date(evenLater.getTime() + 1) })).toBe(0)

    const since = new Date('2020-01-01T10:00:00.000Z')
    expect((await publish(db, editor, entry.id, { at: since })).publishedAt).toEqual(since)
  })

  it('has statuses of its own', async () => {
    const entry = await draft(writer)
    expect((await setStatus(db, writer, entry.id, 'review')).status).toBe('review')
    await expect(setStatus(db, writer, entry.id, 'published')).rejects.toMatchObject(denied)
    await expect(setStatus(db, editor, entry.id, 'nowhere')).rejects.toMatchObject({ code: 'validation' })
    expect((await setStatus(db, editor, entry.id, 'published')).status).toBe('published')
  })

  it('saves queries of the app together with the change', async () => {
    await db.execute(sql.raw('CREATE TABLE IF NOT EXISTS audit (action TEXT NOT NULL, entry TEXT NOT NULL, who TEXT)'))
    const onChange = ({ action, id, userId }: ContentChange) => [sql`INSERT INTO audit (action, entry, who) VALUES (${action}, ${id}, ${userId})`]
    const entry = await createEntry(db, editor, { type: 'article', slug: slug(), title: 'Audited', body: '' }, { ...options, onChange })
    await updateEntry(db, editor, entry.id, { title: 'Changed' }, { ...options, onChange })
    await publish(db, editor, entry.id, { onChange })
    await publish(db, editor, entry.id, { onChange }) // changes nothing
    await unpublish(db, editor, entry.id, { onChange })
    await trash(db, editor, entry.id, { onChange })
    await restore(db, editor, entry.id, { onChange })
    await remove(db, editor, entry.id, { onChange })
    const rows = await readRows<{ action: string; who: string }>(db, sql`SELECT action, who FROM audit WHERE entry = ${entry.id}`)
    expect(rows.map(({ action }) => action)).toEqual(['entry.created', 'entry.updated', 'entry.published', 'entry.unpublished', 'entry.trashed', 'entry.restored', 'entry.removed'])
    expect(rows.every(({ who }) => who === 'editor')).toBe(true)

    const kept = await draft()
    await expect(publish(db, editor, kept.id, { onChange: () => [sql`INSERT INTO nowhere VALUES (1)`] })).rejects.toThrow()
    expect((await getEntry(db, editor, { id: kept.id }))?.status).toBe('draft')
  })

  it('asks the app before somebody else becomes the author', async () => {
    const entry = await draft(editor, { author: 'editor' })
    await expect(updateEntry(db, editor, entry.id, { author: 'writer' }, options)).rejects.toMatchObject({ field: 'author' })
    await expect(updateEntry(db, editor, entry.id, { author: 'writer' }, { ...options, mayAssign: () => false })).rejects.toMatchObject(denied)
    expect((await updateEntry(db, editor, entry.id, { author: 'writer', title: 'Yours' }, { ...options, mayAssign: (id) => id === 'writer' })).author).toBe('writer')
    expect((await updateEntry(db, editor, entry.id, { author: 'writer', title: 'Still yours' }, options)).title).toBe('Still yours')
    await expect(draft(editor, { author: 'writer' })).rejects.toMatchObject({ field: 'author' })
  })

  it('lists in pages, and shows the trash only when asked', async () => {
    const mark = `list${count}`
    const made = []
    for (let day = 1; day <= 5; day++) {
      const entry = await draft(editor, { title: `${mark} Number ${day}`, body: day % 2 ? '<p>odd</p>' : '<p>even</p>' })
      made.push(await publish(db, editor, entry.id, { at: new Date(`2026-01-0${day}T00:00:00.000Z`) }))
    }
    await trash(db, editor, made[0]!.id)
    await unpublish(db, editor, made[1]!.id)
    const titles = (list: { items: readonly { title: string }[] }) => list.items.map(({ title }) => title.at(-1))

    const first = await listEntries(db, null, { types: ['article'], search: mark, limit: 2, withTotal: true })
    expect(titles(first)).toEqual(['5', '4'])
    expect(first).toMatchObject({ total: 3, nextCursor: expect.any(String) })
    const second = await listEntries(db, null, { types: ['article'], search: mark, limit: 2, cursor: first.nextCursor })
    expect(titles(second)).toEqual(['3'])
    expect(second.nextCursor).toBeNull()
    expect(titles(await listEntries(db, null, { search: mark, limit: 2, page: 2 }))).toEqual(['3'])

    const all = await listEntries(db, editor, { search: mark.toUpperCase(), orderBy: 'title', direction: 'asc', withStatusCounts: true })
    expect(titles(all)).toEqual(['2', '3', '4', '5'])
    expect(all.statusCounts).toMatchObject({ published: 3, draft: 1, trashed: 1, scheduled: 0 })
    expect(titles(await listEntries(db, editor, { search: mark, statuses: ['trashed'] }))).toEqual(['1'])
    expect(titles(await listEntries(db, editor, { search: `even ${mark}` })).sort()).toEqual(['2', '4'])
    expect((await listEntries(db, null, { search: `${mark} missing` })).items).toEqual([])
    await expect(listEntries(db, null, { cursor: 'x' })).rejects.toMatchObject({ field: 'cursor' })
    await expect(listEntries(db, null, { types: ['nothing'] })).rejects.toMatchObject({ field: 'types' })
    expect(await getEntry(db, null, { type: 'nothing', slug: 'x' })).toBeNull()
    for (const odd of [' ', 'x'.repeat(300)]) expect(await getEntry(db, null, { type: 'article', slug: odd })).toBeNull()
  })

  it('finds words of other scripts, however they are written', async () => {
    const entry = await draft(editor, { title: 'Привет Élodie' })
    for (const search of ['привет', 'ПРИВЕТ', 'élodie', 'Élodie привет']) {
      expect((await listEntries(db, editor, { search })).items.map(({ id }) => id), search).toEqual([entry.id])
    }
  })

  it('shows members-only entries to members', async () => {
    const entry = await draft(editor, { visibility: 'members' })
    await publish(db, editor, entry.id)
    const read = (actor: Actor | null) => getEntry(db, actor, { id: entry.id })
    expect(await read(null)).toBeNull()
    expect(await read({ userId: 'm', capabilities: ['article.read'] })).toBeNull()
    expect((await read({ userId: 'm', capabilities: ['article.read', 'content.members'] }))?.id).toBe(entry.id)
    expect((await read({ ...system, userId: 'm' }))?.id).toBe(entry.id)
  })

  it('keeps the text of a protected entry for those who know the password', async () => {
    const entry = await draft(editor, { body: '<p>secret words</p>' }), where = { id: entry.id }
    await publish(db, editor, entry.id)
    expect((await setEntryPassword(db, editor, entry.id, 'sesame', { passwords })).passwordProtected).toBe(true)
    expect(await getEntry(db, null, where)).toMatchObject({ title: 'Hello', body: '', passwordProtected: true })
    expect((await getEntry(db, editor, where))?.body).toBe('<p>secret words</p>')
    expect((await listEntries(db, null, { search: 'secret words' })).items).toEqual([])

    expect(await openEntry(db, null, where, { passwords, password: 'wrong' })).toBeNull()
    const opened = await openEntry(db, null, where, { passwords, password: 'sesame' })
    expect(opened?.entry.body).toBe('<p>secret words</p>')
    expect((await openEntry(db, null, where, { passwords, proof: opened!.proof! }))?.entry.body).toBe('<p>secret words</p>')
    await setEntryPassword(db, editor, entry.id, 'other', { passwords })
    expect(await openEntry(db, null, where, { passwords, proof: opened!.proof! })).toBeNull()

    await setEntryPassword(db, editor, entry.id, null, { passwords })
    expect((await getEntry(db, null, where))?.body).toBe('<p>secret words</p>')
    await expect(setEntryPassword(db, customer, entry.id, 'x', { passwords })).rejects.toMatchObject(denied)
  })

  it('gives the text of a protected entry back only to those who may read it, and keeps it', async () => {
    const entry = await draft(editor, { body: '<p>secret words</p>' })
    await publish(db, editor, entry.id)
    const colleague: Actor = { userId: 'colleague', capabilities: rights('read', 'editOthers', 'editPublished', 'publish', 'manageTerms', 'deleteOthers') }
    expect((await publish(db, colleague, entry.id)).body).toBe('<p>secret words</p>')
    expect((await setEntryPassword(db, colleague, entry.id, null, { passwords })).passwordProtected).toBe(false) // it has none yet
    expect(await setEntryPassword(db, colleague, entry.id, 'sesame', { passwords })).toMatchObject({ passwordProtected: true, body: '' })
    for (const password of [null, 'mine']) await expect(setEntryPassword(db, colleague, entry.id, password, { passwords })).rejects.toMatchObject(denied)
    expect((await openEntry(db, null, { id: entry.id }, { passwords, password: 'sesame' }))?.entry.body).toBe('<p>secret words</p>')
    expect((await updateEntry(db, colleague, entry.id, { visibility: 'public' }, options)).body).toBe('')
    const changes: ContentChange[] = [], onChange = (change: ContentChange) => { changes.push(change); return [] }
    for (const change of [
      () => updateEntry(db, colleague, entry.id, { title: 'New' }, { ...options, onChange }),
      () => publish(db, colleague, entry.id), // nothing to do
      () => unpublish(db, colleague, entry.id), () => trash(db, colleague, entry.id), () => restore(db, colleague, entry.id),
    ]) expect(await change()).toMatchObject({ title: 'New', body: '' })
    expect(changes[0]!.after!.body).toBe('<p>secret words</p>')
    const before = (await listRevisions(db, editor, entry.id)).items[0]!.id
    expect((await restoreRevision(db, colleague, entry.id, before, { ...options, mayAssign: () => true })).body).toBe('')
    expect((await updateEntry(db, editor, entry.id, { title: 'Newer' }, options)).body).toBe('<p>secret words</p>')
    for (const password of ['other', null]) expect(await setEntryPassword(db, editor, entry.id, password, { passwords })).toMatchObject({ passwordProtected: password !== null, body: '<p>secret words</p>' })
  })

  it('leaves the protected text out of versions and autosaves too, and says so', async () => {
    const entry = await draft(editor, { body: '<p>secret words</p>' })
    const colleague: Actor = { userId: 'colleague', capabilities: rights('read', 'editOthers', 'manageTerms') }
    await updateEntry(db, editor, entry.id, { body: '<p>other secret</p>' }, options)
    await createAutosave(db, editor, entry.id, { title: 'Soon', body: '<p>next secret</p>' }, options)
    const seen = async (actor: Actor) => {
      const [listed] = (await listRevisions(db, actor, entry.id)).items
      return [listed!, await getRevision(db, actor, entry.id, listed!.id), (await getAutosave(db, actor, entry.id))!] as const
    }
    const open = await seen(colleague)
    expect(open).toEqual(await seen(editor))
    expect(open[0].body).toBe('<p>secret words</p>')
    await setEntryPassword(db, editor, entry.id, 'sesame', { passwords })
    expect(await seen(editor)).toEqual(open)

    const [listed, revision, autosave] = await seen(colleague)
    for (const each of [listed, revision]) expect(each).toMatchObject({ title: 'Hello', body: '', textHidden: true, snapshot: { title: 'Hello', body: '' } })
    expect(autosave).toMatchObject({ snapshot: { title: 'Soon' }, textHidden: true })
    expect(JSON.stringify([listed, revision, autosave])).not.toContain('secret')
    expect(await restoreRevision(db, colleague, entry.id, revision.id, options)).toMatchObject({ passwordProtected: true, body: '' })
    expect((await getEntry(db, editor, { id: entry.id }))?.body).toBe('<p>secret words</p>')

    const mine = await createAutosave(db, colleague, entry.id, { body: '<p>mine</p>' }, options)
    expect(await getAutosave(db, colleague, entry.id, mine.id)).toEqual(mine)
  })

  it('changes and deletes an entry that is longer than it takes now', async () => {
    const long = `<p class="a">${'"x'.repeat(700_000)}</p>`, entry = await draft()
    await db.execute(sql`UPDATE content_entries SET body = ${long} WHERE id = ${entry.id}`)
    expect((await updateEntry(db, editor, entry.id, { title: 'Long' }, options)).body).toBe(long)
    expect((await publish(db, editor, entry.id)).status).toBe('published')
    if (database === 'D1') await expect(updateEntry(db, editor, entry.id, { body: `${long}!` }, options)).rejects.toMatchObject({ code: 'validation', field: 'body' })
    expect((await updateEntry(db, editor, entry.id, { body: long.slice(1_000) }, options)).body).toHaveLength(long.length - 1_000)
    expect((await updateEntry(db, editor, entry.id, { body: 'Short' }, options)).body).toBe('Short')
    const [last, first] = (await listRevisions(db, editor, entry.id)).items
    expect([last!.body, last!.snapshot!.body, first!.body]).toEqual([long.slice(1_000), long.slice(1_000), long])

    expect((await restoreRevision(db, editor, entry.id, first!.id, options)).body).toBe(long)
    expect((await trash(db, editor, entry.id)).status).toBe('trashed')
    await remove(db, editor, entry.id)
    expect(await getEntry(db, editor, { id: entry.id })).toBeNull()
  })

  it('takes no new text that is too long for it', async () => {
    const long = `<p class="a">${'"'.repeat(400_000)}</p>`, entry = await draft()
    if (database === 'PostgreSQL') {
      expect((await updateEntry(db, editor, entry.id, { body: long }, options)).body).toBe(long)
      return
    }
    await expect(updateEntry(db, editor, entry.id, { body: long }, options)).rejects.toMatchObject({ code: 'validation', field: 'body' })
    await expect(draft(editor, { body: long })).rejects.toMatchObject({ code: 'validation', field: 'body' })
    await updateEntry(db, editor, entry.id, { body: 'a'.repeat(900_000) }, options)
    // Fewer letters, and more bytes.
    await expect(updateEntry(db, editor, entry.id, { body: 'ש'.repeat(800_000) }, options)).rejects.toMatchObject({ code: 'validation', field: 'body' })
    expect((await trash(db, editor, entry.id)).status).toBe('trashed')
    await remove(db, editor, entry.id)
    expect(await getEntry(db, editor, { id: entry.id })).toBeNull()
  })

  it('keeps what was there before', async () => {
    const entry = await draft()
    await updateEntry(db, editor, entry.id, { title: 'Two' }, options)
    await updateEntry(db, editor, entry.id, { title: 'Three' }, options)
    const { items, nextCursor } = await listRevisions(db, editor, entry.id, { limit: 1 })
    expect(items.map(({ title }) => title)).toEqual(['Two'])
    const older = await listRevisions(db, editor, entry.id, { cursor: nextCursor })
    expect(older.items.map(({ title }) => title)).toEqual(['Hello'])
    expect((await getRevision(db, editor, entry.id, older.items[0]!.id)).title).toBe('Hello')
    expect((await restoreRevision(db, editor, entry.id, older.items[0]!.id, options)).title).toBe('Hello')
    expect((await listRevisions(db, editor, entry.id)).items.map(({ title }) => title)).toEqual(['Three', 'Two', 'Hello'])
    await expect(listRevisions(db, customer, entry.id)).rejects.toMatchObject(denied)
    for (const odd of [listRevisions(db, editor, 'not-an-id'), getRevision(db, editor, entry.id, 'not-an-id')]) await expect(odd).rejects.toMatchObject(denied)
  })

  it('moves what is below a deleted page up', async () => {
    const [top, middle, bottom] = [slug(), slug(), slug()]
    const make = (name: string, parentId: string | null) => createEntry(db, editor, { type: 'page', slug: name, title: name, body: '', parentId }, options)
    const a = await make(top, null), b = await make(middle, a.id), c = await make(bottom, b.id)
    const changes: ContentChange[] = []
    await remove(db, editor, b.id, { onChange: (change) => { changes.push(change); return [] } })
    const moved = await getEntry(db, editor, { id: c.id })
    expect(moved?.parentId).toBe(a.id)
    expect(changes.find(({ id }) => id === c.id)).toMatchObject({ action: 'entry.updated', at: moved!.updatedAt, after: { parentId: a.id, updatedAt: moved!.updatedAt } })
  })

  it('keeps an import to itself until it is published', async () => {
    const entry = await draft(), session = crypto.randomUUID()
    await publish(db, editor, entry.id)
    await db.execute(sql`INSERT INTO content_import_journal (import_id, host_session_id, manifest_hash, plan_hash, state) VALUES (${crypto.randomUUID()}, ${session}, 'm', 'p', 'staged')`)
    await db.execute(sql`UPDATE content_entries SET host_session_id = ${session} WHERE id = ${entry.id}`)
    expect(await getEntry(db, null, { id: entry.id })).toBeNull()
    expect(await getEntry(db, editor, { id: entry.id })).toBeNull()
    await expect(updateEntry(db, editor, entry.id, { title: 'x' }, options)).rejects.toMatchObject(denied)
    await expect(unpublish(db, editor, entry.id)).rejects.toMatchObject(denied)
    await expect(remove(db, editor, entry.id)).rejects.toMatchObject(denied)
    await expect(listRevisions(db, editor, entry.id)).rejects.toMatchObject(denied)
    expect((await exportContent(db, system)).entries.map(({ id }) => id)).not.toContain(entry.id)
    const [folder, below] = [await draft(editor, { type: 'page' }), await draft(editor, { type: 'page' })]
    await db.execute(sql`UPDATE content_entries SET host_session_id = ${session} WHERE id = ${folder.id}`)
    await expect(draft(editor, { type: 'page', parentId: folder.id })).rejects.toMatchObject({ field: 'parentId' })
    await expect(updateEntry(db, editor, below.id, { parentId: folder.id }, options)).rejects.toMatchObject({ field: 'parentId' })
    // Its statuses do not stand in the way of new entries.
    await saveDefinitions(db, [{ kind: 'status', origin: 'code', definition: normalizeContentStatusDefinition({ ...review, key: 'imported' }) }])
    await db.execute(sql`UPDATE content_status_definitions SET host_session_id = ${session} WHERE key = 'imported'`)
    expect((await draft()).status).toBe('draft')
    await db.execute(sql`UPDATE content_import_journal SET state = 'published' WHERE host_session_id = ${session}`)
    expect((await getEntry(db, null, { id: entry.id }))?.id).toBe(entry.id)
  })

  it('lets entries follow when their type changes', async () => {
    const entry = await draft()
    const child = await createEntry(db, editor, { type: 'page', slug: slug(), title: 'Child', body: '', parentId: (await createEntry(db, editor, { type: 'page', slug: slug(), title: 'Parent', body: '' }, options)).id }, options)
    await registerContentTypes(db, [{ ...article, name: 'Post' }])
    expect(await getEntry(db, editor, { id: entry.id })).toMatchObject({ typeDefinitionRevision: 2 })
    expect((await updateEntry(db, editor, entry.id, { title: 'Goes on' }, options)).title).toBe('Goes on')
    await registerContentTypes(db, [{ ...article, name: 'Post' }])
    expect((await resolveContentType(db, 'article')).revision).toBe(2)

    await expect(registerContentTypes(db, [{ ...page, hierarchical: false }])).rejects.toMatchObject({ code: 'strategy-conflict' })
    await expect(registerContentTypes(db, [{ ...article, statusKeys: ['published'] }])).rejects.toMatchObject({ code: 'strategy-conflict' })
    expect((await getEntry(db, editor, { id: child.id }))?.title).toBe('Child')
  })

  describe('entries of an earlier version', () => {
    const insert = async (type: string, status: string, name: string) => {
      const id = crypto.randomUUID()
      await db.execute(sql`INSERT INTO content_entries (id, slug, type, title, body, status, author, last_edited_by, published_at)
        VALUES (${id}, ${name}, ${type}, ${name}, 'old', ${status}, 'writer', 'writer', '2025-01-01T00:00:00.000Z')`)
      return id
    }
    const news = { key: 'news', name: 'News', public: true, rewrite: false } as const, memo = { key: 'memo', name: 'Memo', public: false }
    const known = async () => ({
      types: await readRows<{ key: string }>(db, sql`SELECT key, version FROM content_type_definitions ORDER BY key`),
      statuses: await readRows<{ key: string }>(db, sql`SELECT key, version FROM content_status_definitions ORDER BY key`),
    })

    it('stay as they are until you said for each type whether it is public', async () => {
      const tagged = await insert('news', 'published', 'old-news')
      await insert('news', 'waiting', 'old-waiting')
      await insert('memo', 'published', 'old-memo')
      await insert("Editor's pick", 'published', 'old-pick')
      const term = crypto.randomUUID()
      await db.execute(sql`INSERT INTO taxonomy_terms (id, taxonomy, slug, name, created_at) VALUES (${term}, 'region', 'north', 'North', '2025-01-01T00:00:00.000Z')`)
      await db.execute(sql`INSERT INTO taxonomy_assignments (entity_type, entity_id, term_id) VALUES ('content', ${tagged}, ${term})`)
      await expect(listEntries(db, null, { types: ['news'] })).rejects.toMatchObject({ field: 'types' })

      const before = await known(), report = { key: 'report', name: 'Report', public: true }
      const error: unknown = await moveOldContent(db, { types: [report, { ...memo, public: undefined as never }] }).catch((thrown: unknown) => thrown)
      expect(error).toMatchObject({ code: 'integrity', publicError: null })
      const { message } = error as Error
      expect(message).toContain("{ key: 'memo', name: 'Memo', public: … }")
      expect(message).toContain("{ key: 'news', name: 'News', public: …, taxonomies: ['region'] }")
      expect(message).toContain("WHERE type = 'Editor''s pick'")
      expect(message).not.toMatch(/article|page/)
      await expect(moveOldContent(db, { types: [news, report] })).rejects.toThrow("'memo'")
      expect(await known()).toEqual(before)
    })

    it('can be read after that, by those who may', async () => {
      await db.execute(sql`UPDATE content_entries SET type = 'news' WHERE type = 'Editor''s pick'`)
      await insert('news', 'On hold', 'old-hold')
      expect(await moveOldContent(db, { types: [news, memo] })).toEqual({ statuses: ['waiting'], skipped: ['On hold'] })
      const seen = async (actor: Actor | null, type: string) => (await listEntries(db, actor, { types: [type], orderBy: 'title', direction: 'asc' })).items.map((entry) => entry.slug)
      expect(await seen(null, 'news')).toEqual(['old-news', 'old-pick'])
      expect(await seen(null, 'memo')).toEqual([])
      expect(await seen({ userId: 'reader', capabilities: ['memo.read'] }, 'memo')).toEqual(['old-memo'])
      const newsEditor: Actor = { userId: 'e', capabilities: Object.values((await resolveContentType(db, 'news')).capabilities) }
      expect(await seen(newsEditor, 'news')).toEqual(['old-news', 'old-pick', 'old-waiting'])
      const again = await known()
      expect(await moveOldContent(db, { types: [news, memo] })).toEqual({ statuses: [], skipped: ['On hold'] })
      expect(await moveOldContent(db)).toEqual({ statuses: [], skipped: ['On hold'] })
      expect(await known()).toEqual(again)

      // The code can still say what the status means.
      const waiting = { ...defaultContentStatuses().find(({ key }) => key === 'published')!, key: 'waiting', label: 'Waiting' }
      await registerContentTypes(db, [news], { statuses: [...defaultContentStatuses(), review, waiting] })
      expect(await seen(null, 'news')).toEqual(['old-news', 'old-pick', 'old-waiting'])
      await expect(registerContentTypes(db, [news], { statuses: [...defaultContentStatuses(), { ...waiting, published: false, publiclyQueryable: false, transitionInput: 'none' }] })).rejects.toMatchObject({ code: 'strategy-conflict' })
      await saveDefinitions(db, [{ kind: 'status', origin: 'db', definition: { ...review, key: 'waiting' } }])
      expect(await seen(null, 'news')).toContain('old-waiting')
    })
  })

  it('keeps what somebody is writing, next to the entry', async () => {
    const entry = await createEntry(db, writer, { type: 'article', slug: 'autosaved', title: 'Before', body: '' }, options)
    expect(await getAutosave(db, writer, entry.id)).toBeNull()
    const first = await createAutosave(db, writer, entry.id, { title: 'One' }, { ...options, operationId: 'autosave-1' })
    expect(first).toMatchObject({ entryId: entry.id, snapshot: { title: 'One' }, createdBy: 'writer', parentRevisionId: null })
    expect((await createAutosave(db, writer, entry.id, { title: 'One' }, { ...options, operationId: 'autosave-1' })).id).toBe(first.id)
    await expect(createAutosave(db, writer, entry.id, { title: 'Other' }, { ...options, operationId: 'autosave-1' })).rejects.toMatchObject({ code: 'operation-conflict' })

    const saved = await updateEntry(db, writer, entry.id, { title: 'Saved' }, options)
    const [revision] = (await listRevisions(db, writer, entry.id)).items
    const second = await createAutosave(db, writer, entry.id, { title: 'Two' }, { ...options, parentRevisionId: revision!.id })
    expect(await getAutosave(db, writer, entry.id)).toEqual(second)
    expect(await getAutosave(db, writer, entry.id, first.id)).toEqual(first)
    expect((await getEntry(db, writer, { id: entry.id }))?.title).toBe('Saved')
    await expect(createAutosave(db, writer, entry.id, { title: 'x' }, { ...options, parentRevisionId: crypto.randomUUID() })).rejects.toMatchObject({ field: 'parentRevisionId' })
    for (const attempt of [() => getAutosave(db, customer, entry.id), () => createAutosave(db, customer, entry.id, { title: 'x' }, options)]) await expect(attempt()).rejects.toMatchObject({ code: 'access-denied' })
    expect((await updateEntry(db, writer, entry.id, second.snapshot, { ...options, version: saved.updatedAt })).title).toBe('Two')

    const [top, below] = [await createEntry(db, editor, { type: 'page', slug: slug(), title: 'Top', body: '' }, options), await createEntry(db, editor, { type: 'page', slug: slug(), title: 'Below', body: '' }, options)]
    for (const parentId of [null, top.id]) expect((await createAutosave(db, editor, below.id, { parentId }, options)).snapshot).toEqual({ parentId })
    await expect(createAutosave(db, editor, below.id, { parentId: below.id }, options)).rejects.toMatchObject({ field: 'parentId' })
    await expect(createAutosave(db, editor, 'not-an-id', { title: 'x' }, options)).rejects.toMatchObject({ code: 'access-denied' })
  })

  it('takes a complete definition as well', async () => {
    const { origin: _origin, ...event } = defineContentType({ key: 'event', name: 'Event', public: false })
    await registerContentTypes(db, [event])
    expect(await resolveContentType(db, 'event')).toMatchObject({ origin: 'code', public: false, active: true })
  })
})

it('refuses a client without transactions', async () => {
  await expect(createEntry({} as never, editor, { type: 'article', slug: 'x', title: 'x', body: '' }, options)).rejects.toThrow('neon(url, schema)')
})
