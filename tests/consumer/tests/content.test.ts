import { sql } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import { createEntry, getEntry, listEntries, publish, registerContentTypes, remove, schedule, unpublish, updateEntry, type Actor, type ContentVisibility } from '@openprim/content'
import { feedFrom } from '@openprim/content/feed'
import { countTerms, createTerm, deleteTerm, listTerms, type TaxonomyDb } from '@openprim/taxonomy'
import { createContentDb, post, ROLES, type ContentDb } from '../src/blueprints/cms/wiring/content'

const options = { sanitize: (html: string) => html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '') }
const author: Actor = { userId: 'author-1', capabilities: ROLES.author }
const other: Actor = { userId: 'other', capabilities: ROLES.author }
const member: Actor = { userId: 'member-1', capabilities: [post.capabilities.read, 'content.members'] }
const customer: Actor = { userId: 'customer-1', capabilities: [] }

describe('content through the public package', () => {
  let db: ContentDb
  let editor: Actor
  beforeEach(async () => {
    ;({ db, editorActor: editor } = await createContentDb())
  })
  const draft = (actor: Actor, slug: string, visibility: ContentVisibility = 'public') => createEntry(db, actor, { type: 'post', slug, title: slug, body: 'b', visibility }, options)
  const slugs = async (actor: Actor | null) => (await listEntries(db, actor)).items.map(({ slug }) => slug).sort()

  it('writes, schedules, publishes, takes back and deletes', async () => {
    const entry = await createEntry(db, editor, { type: 'post', slug: 'launch', title: 'Launch', body: '<p>hi</p><script>x</script>' }, options)
    expect(entry).toMatchObject({ status: 'draft', body: '<p>hi</p>' })
    expect((await schedule(db, editor, entry.id, new Date('2099-01-01T00:00:00.000Z'))).status).toBe('scheduled')
    expect((await publish(db, editor, entry.id)).status).toBe('published')
    expect(await slugs(null)).toEqual(['launch'])
    expect((await unpublish(db, editor, entry.id)).status).toBe('draft')
    await remove(db, editor, entry.id)
    expect(await getEntry(db, editor, { type: 'post', slug: 'launch' })).toBeNull()
  })

  it('refuses what somebody has no right for', async () => {
    const owned = await draft(author, 'mine')
    for (const actor of [customer, other]) {
      await expect(publish(db, actor, owned.id)).rejects.toMatchObject({ code: 'access-denied' })
      await expect(updateEntry(db, actor, owned.id, { visibility: 'private' }, options)).rejects.toMatchObject({ code: 'access-denied' })
      await expect(remove(db, actor, owned.id)).rejects.toMatchObject({ code: 'access-denied' })
    }
    await expect(draft(author, 'bad', 'secret' as never)).rejects.toMatchObject({ code: 'validation', field: 'visibility' })
  })

  it('shows everybody what they may read, and the public the rest', async () => {
    await draft(author, 'draft')
    for (const visibility of ['public', 'private', 'members'] as const) await publish(db, editor, (await draft(author, visibility, visibility)).id)
    expect(await slugs(null)).toEqual(['public'])
    expect(await slugs(customer)).toEqual(['public'])
    expect(await slugs(other)).toEqual(['public'])
    expect(await slugs(member)).toEqual(['members', 'public'])
    expect(await slugs(author)).toEqual(['draft', 'members', 'public'])
    expect(await slugs(editor)).toEqual(['draft', 'members', 'private', 'public'])
    expect(await getEntry(db, null, { type: 'post', slug: 'private' })).toBeNull()

    const rss = await feedFrom(db, { types: ['post'] }, 'rss', { title: 'Site', siteUrl: 'https://x.test/', feedUrl: 'https://x.test/feed.xml' })
    expect(rss).toContain('/post/public')
    expect(rss).not.toMatch(/\/post\/(private|members|draft)/)
  })

  it('gives entries the terms of the taxonomy package', async () => {
    const terms = db as unknown as TaxonomyDb, manager: Actor = { userId: 'm', capabilities: ['taxonomy.manage'] }
    await registerContentTypes(db, [{ ...post, taxonomies: ['category'] }])
    const music = await createTerm(terms, manager, { taxonomy: 'category', slug: 'music', name: 'Music' })
    const jazz = await createTerm(terms, manager, { taxonomy: 'category', slug: 'jazz', name: 'Jazz', parentId: music.id })
    expect((await listTerms(terms, 'category')).map(({ slug, depth }) => [slug, depth])).toEqual([['music', 0], ['jazz', 1]])

    // Whoever may write the entry and has `manageTerms` of its type chooses its terms.
    const tagger: Actor = { ...author, capabilities: [...ROLES.author, post.capabilities.manageTerms] }
    const entry = await createEntry(db, tagger, { type: 'post', slug: 'concert', title: 'Concert', body: '', termIds: [music.id, jazz.id] }, options)
    await publish(db, editor, entry.id)
    const found = async () => (await listEntries(db, null, { taxonomy: [{ taxonomy: 'category', termIds: [jazz.id], operator: 'or' }] })).items.map(({ slug }) => slug)
    expect(await found()).toEqual(['concert'])
    await deleteTerm(terms, manager, jazz.id)
    expect(await found()).toEqual([])
    expect((await getEntry(db, null, { id: entry.id }))?.terms).toEqual([music])

    await remove(db, editor, entry.id)
    expect(await countTerms(terms, { taxonomy: 'category', entityType: 'content' })).toEqual(new Map([[music.id, 0]]))
  })

  it('works in a transaction of the app', async () => {
    await expect(db.transaction(async (tx) => {
      await publish(tx, editor, (await createEntry(tx, editor, { type: 'post', slug: 'undone', title: 'Undone', body: '' }, options)).id)
      await tx.execute(sql`SELECT 1 / 0`)
    })).rejects.toThrow()
    expect(await slugs(editor)).toEqual([])
  })
})
