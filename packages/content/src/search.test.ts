import { searchEntities, type Hit } from '@openprim/search'
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from 'vitest'
import { system, type Actor } from '@openprim/util/actor'
import { bothDatabases } from './d1-harness.js'
import { createEntry, publish, setEntryPassword, updateEntry } from './entries.js'
import { registerContentTypes } from './register.js'
import { createContentSearch, pushSearch, type ContentSearchHit } from './search.js'
import { safeSnippet } from './search-snippet.js'
import { pushSchema } from './tables.js'

const editor: Actor = { ...system, userId: 'editor' }
const options = { sanitize: (html: string) => html }
const passwords = { hash: async () => ({ credential: 'x', version: 'v1' }), verify: async () => true, issueProof: async () => 'p', verifyProof: async () => true }

it('gives the hits that @openprim/search takes', () => { expectTypeOf<ContentSearchHit>().toEqualTypeOf<Hit>() })

describe.each(await bothDatabases())('search on %s', (_name, { db, stop }) => {
  const add = async (slug: string, title: string, body: string, more: object = {}) => {
    const entry = await createEntry(db, editor, { type: 'post', slug, title, body, ...more }, options)
    return publish(db, editor, entry.id)
  }
  beforeAll(async () => {
    await pushSchema(db)
    await registerContentTypes(db, [{ key: 'post', name: 'Post', public: true }, { key: 'page', name: 'Page', public: true }])
    await add('before', 'Written before the index', 'An alpaca')
    await pushSearch(db)
    await pushSearch(db) // can run again
    await add('table', 'Oak table', '<p>Made <img src=x onerror="alert(1)"> of oak &amp; steel by hand</p>')
    await add('chair', 'A chair', '<p>Also oak</p>')
    await add('members', 'Oak for members', 'oak', { visibility: 'members' })
    await createEntry(db, editor, { type: 'post', slug: 'draft', title: 'Oak draft', body: 'oak' }, options)
    await setEntryPassword(db, editor, (await add('locked', 'Locked', 'oak secret')).id, 'x', { passwords })
  }, 90_000)
  afterAll(() => stop())
  const find = async (query: string, actor: Actor | null = null, types?: string[]) => {
    const { groups } = await searchEntities({ content: createContentSearch({ types }) }, { query, ctx: { db, actor }, limit: 10 })
    return groups[0] ?? { hits: [], total: 0 }
  }
  const titles = async (...args: Parameters<typeof find>) => (await find(...args)).hits.map(({ title }) => title)

  it('finds what this person may read, the best match first', async () => {
    expect(await titles('oak')).toEqual(['Oak table', 'A chair'])
    expect((await find('oak')).total).toBe(2)
    expect((await titles('oak', editor)).sort()).toEqual(['A chair', 'Locked', 'Oak draft', 'Oak for members', 'Oak table'])
    expect(await titles('oak', null, ['page'])).toEqual([])
  })

  it('finds every word, also by its beginning, and entries from before the index', async () => {
    expect(await titles('oak ste')).toEqual(['Oak table'])
    expect(await titles('oak missing')).toEqual([])
    expect(await titles('alpa')).toEqual(['Written before the index'])
    for (const odd of ['', '"', "' OR 1=1", '***', 'oak AND NOT (']) await expect(find(odd)).resolves.toBeDefined()
  })

  it('follows a change', async () => {
    const entry = await add('late', 'Late', 'walnut')
    expect(await titles('walnut')).toEqual(['Late'])
    await updateEntry(db, editor, entry.id, { body: 'cherry' }, options)
    expect([await titles('walnut'), await titles('cherry')]).toEqual([[], ['Late']])
  })

  it('marks the words, and leaves no other markup in the snippet', async () => {
    const snippet = (await find('steel')).hits[0]!.snippetHtml!
    expect(snippet).toContain('<mark>steel</mark>')
    expect(snippet).toContain('&amp; <mark>')
    expect(snippet.replace(/<\/?mark>/g, '')).not.toMatch(/[<>"]/)
  })
})

describe('safeSnippet', () => {
  it('escapes a tag that the excerpt cut in half', () => {
    expect(safeSnippet('x" onerror=alert(1)> \u0001hit\u0002 <img src=x onerror=alert(1) ', { start: '<mark>', stop: '</mark>' }))
      .toBe('x&quot; onerror=alert(1)&gt; <mark>hit</mark> &lt;img src=x onerror=alert(1) ')
  })
})
