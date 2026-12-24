import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createTerm, type TaxonomyDb } from '@openprim/taxonomy'
import { system, type Actor } from '@openprim/util/actor'
import { bothDatabases } from './d1-harness.js'
import { createEntry, listEntries, publish, type EntryQuery } from './entries.js'
import type { ContentEntry } from './model.js'
import { registerContentTypes } from './register.js'
import { pushSchema } from './tables.js'

const editor: Actor = { ...system, userId: 'editor' }

describe.each(await bothDatabases())('filters of a list on %s', (_name, { db, stop }) => {
  const made: Record<string, ContentEntry> = {}
  const terms: Record<string, string> = {}
  beforeAll(async () => {
    await pushSchema(db)
    await registerContentTypes(db, [
      { key: 'post', name: 'Post', public: true, taxonomies: ['topic'] },
      { key: 'page', name: 'Page', public: true, hierarchical: true },
      { key: 'note', name: 'Note', public: false },
    ])
    for (const slug of ['news', 'sport']) terms[slug] = (await createTerm(db as unknown as TaxonomyDb, editor, { taxonomy: 'topic', slug, name: slug })).id
    const add = async (type: string, slug: string, day: number, more: object = {}) => {
      const entry = await createEntry(db, editor, { type, slug, title: slug, body: '', ...more }, { sanitize: (html) => html, mayAssign: () => true })
      made[slug] = await publish(db, editor, entry.id, { at: new Date(`2026-02-0${day}T12:00:00.000Z`) })
    }
    await add('post', 'one', 1, { termIds: [terms.news] })
    await add('post', 'both', 2, { termIds: [terms.news, terms.sport], author: 'guest' })
    await add('post', 'members', 3, { visibility: 'members' })
    await add('page', 'parent', 4)
    await add('page', 'child', 5, { parentId: made.parent!.id })
    await add('note', 'internal', 6)
  }, 90_000)
  afterAll(() => stop())
  const slugs = async (query: EntryQuery, actor: Actor | null = editor) => (await listEntries(db, actor, query)).items.map(({ slug }) => slug)

  it('finds by type, author, parent, term, date, visibility and id', async () => {
    expect(await slugs({ types: ['post'] })).toEqual(['members', 'both', 'one'])
    expect(await slugs({ authors: ['guest'] })).toEqual(['both'])
    expect(await slugs({ types: ['page'], parentId: null })).toEqual(['parent'])
    expect(await slugs({ parentId: made.parent!.id })).toEqual(['child'])
    const topic = (operator: 'and' | 'or') => ({ taxonomy: [{ taxonomy: 'topic', termIds: [terms.news!, terms.sport!], operator }] })
    expect(await slugs(topic('or'))).toEqual(['both', 'one'])
    expect(await slugs(topic('and'))).toEqual(['both'])
    const many = Array.from({ length: 120 }, () => crypto.randomUUID())
    expect(await slugs({ taxonomy: [{ taxonomy: 'topic', termIds: [terms.news!, ...many], operator: 'and' }] })).toEqual([])
    for (const odd of [{ page: Number.MAX_SAFE_INTEGER }, { date: { after: new Date('+012026-01-01T00:00:00.000Z') } }]) await expect(slugs(odd)).rejects.toMatchObject({ code: 'validation' })
    expect(await slugs({ date: { after: new Date('2026-02-02T12:00:00.000Z'), before: new Date('2026-02-04T12:00:00.000Z') } })).toEqual(['parent', 'members', 'both'])
    expect(await slugs({ visibility: ['members'] })).toEqual(['members'])
    expect(await slugs({ slugs: ['one', 'child'], orderBy: 'title', direction: 'asc' })).toEqual(['child', 'one'])
    expect(await slugs({ includeIds: [made.one!.id, made.both!.id], excludeIds: [made.one!.id] })).toEqual(['both'])
    // More than D1 takes as single values.
    expect(await slugs({ includeIds: [made.one!.id, ...Array.from({ length: 300 }, () => crypto.randomUUID())] })).toEqual(['one'])
  })

  it('gives everybody what visitors see, and more only with a right', async () => {
    const open = ['child', 'parent', 'both', 'one']
    expect(await slugs({}, null)).toEqual(open)
    expect(await slugs({}, { userId: 'customer', capabilities: [] })).toEqual(open)
    expect(await slugs({}, { userId: 'staff', capabilities: ['note.read'] })).toEqual(['internal', ...open])
    expect(await slugs({}, { userId: 'member', capabilities: ['post.read', 'content.members'] })).toEqual(['child', 'parent', 'members', 'both', 'one'])
  })

  it('leaves out an entry whose type was changed without it', async () => {
    await db.execute(sql`UPDATE content_entries SET type_definition_revision = 99 WHERE id = ${made.one!.id}`)
    expect(await slugs({ types: ['post'] }, null)).toEqual(['both'])
    await db.execute(sql`UPDATE content_entries SET type_definition_revision = 1 WHERE id = ${made.one!.id}`)
  })

  it('takes an address in every script, but only one part of it', async () => {
    const make = (slug: string) => createEntry(db, editor, { type: 'note', slug, title: 'x', body: '' }, { sanitize: (html) => html })
    expect((await make('über-uns.中文')).slug).toBe('über-uns.中文')
    for (const slug of ['a/b', '..', 'a b', 'a?b', '"x']) await expect(make(slug), slug).rejects.toMatchObject({ code: 'validation', field: 'slug' })
  })

  it('says what is wrong with a query', async () => {
    for (const [query, field] of [[{ limit: 0 }, 'limit'], [{ page: 0 }, 'page'], [{ orderBy: 'size' }, 'orderBy'], [{ parentId: 'x' }, 'parentId'], [{ colour: 'red' }, 'query.colour']] as const) {
      await expect(listEntries(db, null, query as never)).rejects.toMatchObject({ code: 'validation', field })
    }
  })
})
