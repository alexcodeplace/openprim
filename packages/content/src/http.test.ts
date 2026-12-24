import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Actor } from '@openprim/util/actor'
import { bothDatabases } from './d1-harness.js'
import { createEntry, getEntry, publish, setEntryPassword } from './entries.js'
import { handleContent } from './http.js'
import type { ContentEntry } from './model.js'
import { registerContentTypes } from './register.js'
import { pushSchema } from './tables.js'

const SITE = 'https://app.example.com'
const rights = (...names: string[]) => names.map((name) => `post.${name}`)
const editor: Actor = { userId: 'editor', capabilities: rights('create', 'read', 'readPrivate', 'editOwn', 'editOthers', 'editPrivate', 'editPublished', 'publish', 'deleteOwn', 'deleteOthers') }
const author: Actor = { userId: 'author', capabilities: rights('create', 'read', 'editOwn') }
const customer: Actor = { userId: 'customer', capabilities: [] }
const sanitize = (html: string) => html
const passwords = { hash: async (password: string) => ({ credential: password, version: crypto.randomUUID() }), verify: async () => false, issueProof: async () => '', verifyProof: async () => false }
type Answer = Record<string, unknown> & { list: { items: ContentEntry[]; total: number }; error: { code: string; fields: { field: string }[] } }

describe.each(await bothDatabases())('handleContent on %s', (_name, { db, stop }) => {
  beforeAll(async () => {
    await pushSchema(db)
    await registerContentTypes(db, [{ key: 'post', name: 'Post', public: true }])
  }, 90_000)
  afterAll(() => stop())

  const ask = async (actor: Actor | null, call: string, input: object = {}, { origin = SITE, report = vi.fn(), client = db } = {}) => {
    const reads = call === 'list', query = new URLSearchParams({ call, ...(reads ? { input: JSON.stringify(input) } : {}) })
    const response = await handleContent(new Request(`${SITE}/api/content?${query}`, reads ? {} : { method: 'POST', headers: { origin }, body: JSON.stringify(input) }), { db: client, origin: SITE, actor: () => actor, sanitize, report })
    return { status: response.status, answer: await response.json() as Answer }
  }
  const make = (who: Actor, slug: string, more: object = {}) => createEntry(db, who, { type: 'post', slug, title: slug, body: 'text', ...more }, { sanitize })
  const listed = async (actor: Actor, query: object = {}) => (await ask(actor, 'list', { orderBy: 'title', direction: 'asc', ...query })).answer.list.items.map(({ slug }) => slug)

  it('shows drafts, private entries, the trash and imports only to those who may see them', async () => {
    const all = { shown: await make(editor, 'a-shown'), secret: await make(editor, 'b-private', { visibility: 'private' }), draft: await make(editor, 'c-draft'), own: await make(author, 'd-own'), trashed: await make(editor, 'e-trashed'), imported: await make(editor, 'f-imported') }
    for (const { id } of [all.shown, all.secret, all.imported]) await publish(db, editor, id)
    expect((await ask(editor, 'trash', { id: all.trashed.id })).status).toBe(200)
    const session = crypto.randomUUID()
    await db.execute(sql`INSERT INTO content_import_journal (import_id, host_session_id, manifest_hash, plan_hash, state) VALUES (${crypto.randomUUID()}, ${session}, 'm', 'p', 'staged')`)
    await db.execute(sql`UPDATE content_entries SET host_session_id = ${session} WHERE id = ${all.imported.id}`)

    expect(await listed(customer)).toEqual(['a-shown'])
    expect(await listed(author)).toEqual(['a-shown', 'd-own'])
    expect(await listed(editor)).toEqual(['a-shown', 'b-private', 'c-draft', 'd-own'])
    for (const [actor, trashed] of [[customer, []], [author, []], [editor, ['e-trashed']]] as const) {
      expect(await listed(actor, { statuses: ['trashed'] })).toEqual(trashed)
      expect(await listed(actor, { includeIds: [all.imported.id] })).toEqual([])
    }
    expect(await listed(customer, { includeIds: [all.secret.id, all.draft.id], visibility: ['private', 'public'], statuses: ['draft', 'published'] })).toEqual([])
    expect((await ask(customer, 'list', { search: 'draft', withTotal: true, withStatusCounts: true })).answer.list).toMatchObject({ total: 0, statusCounts: { draft: 0 } })
    expect(await ask(null, 'list')).toMatchObject({ status: 401, answer: { error: { code: 'INVALID_SESSION' } } })

    // Somebody without the right hears the same as when the entry is not there.
    for (const call of ['update', 'publish', 'schedule', 'unpublish', 'trash', 'restore', 'remove']) {
      const more = { patch: { title: 'Mine' }, version: all.draft.updatedAt, at: new Date(Date.now() + 86_400_000) }
      const missing = await ask(author, call, { id: crypto.randomUUID(), ...more })
      expect(missing, call).toMatchObject({ status: 404, answer: { error: { code: 'CONTENT_NOT_FOUND' } } })
      for (const { id } of [all.draft, all.secret, all.imported]) expect(await ask(author, call, { id, ...more }), call).toEqual(missing)
      expect(await ask(editor, call, { id: all.imported.id, ...more }), call).toEqual(missing)
    }
    expect((await getEntry(db, editor, { id: all.draft.id }))?.title).toBe('c-draft')
  })

  it('leaves out the text of a protected entry, also when something else in it changed', async () => {
    const { id } = await make(editor, 'protected', { body: 'secret words' })
    const { updatedAt: version } = await setEntryPassword(db, editor, id, 'sesame', { passwords })
    expect((await ask(editor, 'list', { includeIds: [id] })).answer.list.items).toMatchObject([{ passwordProtected: true, body: '' }])
    expect((await ask(editor, 'list', { includeIds: [id], search: 'secret' })).answer.list.items).toEqual([])
    expect((await ask(editor, 'update', { id, patch: { title: 'New' }, version })).answer.update).toMatchObject({ title: 'New', body: '' })
    for (const body of ['', 'mine']) {
      const { updatedAt } = (await getEntry(db, editor, { id }))!
      expect(await ask(editor, 'update', { id, patch: { body }, version: updatedAt })).toMatchObject({ status: 422, answer: { error: { code: 'CONTENT_TEXT_HIDDEN', message: expect.stringContaining('has a password'), fields: [{ field: 'body', message: expect.stringContaining('has a password') }] } } })
    }
    for (const call of ['publish', 'publish', 'unpublish', 'trash', 'restore']) expect((await ask(editor, call, { id })).answer[call], call).toMatchObject({ title: 'New', body: '' })
  })

  it('takes a change only from its own site, and only what belongs in an entry', async () => {
    const input = { type: 'post', slug: 'foreign', title: 'x', body: '' }
    expect(await ask(editor, 'create', { input }, { origin: 'https://evil.example' })).toMatchObject({ status: 403, answer: { error: { code: 'WRONG_ORIGIN' } } })
    for (const [field, value] of Object.entries({ status: 'published', publishedAt: new Date(), passwordProtected: false, lastEditedBy: 'ann', id: crypto.randomUUID(), parentId: 1, body: 1, visibility: 'all' })) {
      expect(await ask(editor, 'create', { input: { ...input, [field]: value } }), field).toMatchObject({ status: 422, answer: { error: { code: 'CONTENT_INVALID', fields: [{ field }] } } })
    }
    expect(await listed(editor, { slugs: ['foreign'] })).toEqual([])
  })

  it('names the input that was wrong, and keeps what broke to itself', async () => {
    const { id } = await make(editor, 'odd')
    expect(await ask(editor, 'schedule', { id, at: new Date(0) })).toMatchObject({ status: 422, answer: { error: { code: 'CONTENT_INVALID', fields: [{ field: 'at', message: 'Please choose a time in the future.' }] } } })
    expect(await ask(editor, 'schedule', { id, at: '+012026-01-01T00:00:00.000Z' })).toMatchObject({ status: 422, answer: { error: { code: 'INVALID_INPUT', fields: [{ field: 'at' }] } } })
    for (const [field, value] of Object.entries({ limit: 201, page: 1e15, cursor: 'x', includeIds: ['x'], types: ['unknown'], search: 'x'.repeat(2_001) })) {
      expect(await ask(editor, 'list', { [field]: value }), field).toMatchObject({ status: 422, answer: { error: { code: 'CONTENT_QUERY_INVALID', fields: [{ field }] } } })
    }
    expect((await ask(editor, 'create', { input: { body: 'a'.repeat(9 * 1024 * 1024) } })).status).toBe(413)

    const report = vi.fn(), client = { execute: async () => { throw new Error('password of the database') } } as unknown as typeof db
    const broken = await ask(editor, 'list', {}, { client, report })
    expect(broken).toMatchObject({ status: 500, answer: { error: { code: 'INTERNAL', fields: [] } } })
    expect(JSON.stringify(broken)).not.toContain('password')
    expect(report).toHaveBeenCalledOnce()
  })
})
