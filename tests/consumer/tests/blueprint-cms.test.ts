/**
 * Checks how the content, authentication, and SEO packages work together.
 *
 * This is NOT a re-test of each module's surface (content.test.ts, seo.test.ts already do that).
 * It proves the ONE thing a blueprint exists to prove: that the preset's modules COMPOSE into a real
 * editorial flow and the SEAMS BETWEEN THEM hold. The flow: an editor creates and publishes a post —
 *
 *   auth (who is calling?) → content object-level authz (may they publish?) → put → publish
 *     → seo metadata projection + feed syndication
 *
 * The security property under test is FAIL-CLOSED composition: an unauthenticated caller is rejected
 * BEFORE any content row is written; an authenticated non-publisher hits access-denied on publish
 * with no published row.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { InvalidSessionError, type Auth, type AuthRequest } from '@openprim/auth'
import { contentEntries, createEntry, getEntry, listEntries, publish, type ContentEntry } from '@openprim/content'
import { toFeed, type FeedMeta } from '@openprim/content/feed'
import { bearer, createExampleAuth, stranger } from '../src/blueprints/cms/wiring/auth'
import { createContentDb, ROLES, type ContentDb, type SeededContent } from '../src/blueprints/cms/wiring/content'
import { projectEntrySeo, type CmsSiteConfig, type EntrySeoMetadata } from '../src/blueprints/cms/wiring/seo'

const options = { sanitize: (html: string) => html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '') }

const SITE: CmsSiteConfig = {
  subdomain: 'cms',
  baseDomain: 'platform.test',
  indexingEnabled: true,
}

const FEED_META: FeedMeta = {
  title: 'CMS Demo',
  siteUrl: 'https://cms.platform.test',
  feedUrl: 'https://cms.platform.test/feed.xml',
  description: 'Editorial feed',
}

type PublishDeps = {
  auth: Auth<keyof typeof ROLES>
  db: ContentDb
  site: CmsSiteConfig
  feedMeta: FeedMeta
}

type PublishInput = {
  request: AuthRequest
  slug: string
  type: string
  title: string
  body: string
}

type PublishResult = {
  entry: ContentEntry
  seo: EntrySeoMetadata
  rss: string
  jsonFeed: string
}

/**
 * Host-owned glue a real app writes (the blueprint NAMES it; here it lives in the test as the
 * composition under proof). ORDER matters: session resolution runs before any content write — that
 * ordering is the fail-closed property the unauthenticated case asserts.
 */
async function runEditorPublish(deps: PublishDeps, input: PublishInput): Promise<PublishResult> {
  // 1. AUTH — resolve the caller's identity; fail-closed before any content row is written.
  const actor = await deps.auth.require(input.request, 'author', new Headers())

  // 2. CONTENT — a draft first. Each call checks the rights of this person.
  const draft = await createEntry(deps.db, actor, { slug: input.slug, type: input.type, title: input.title, body: input.body }, options)
  await publish(deps.db, actor, draft.id)

  // 3. What a visitor gets now.
  const entry = await getEntry(deps.db, null, { type: input.type, slug: input.slug })
  if (!entry) throw new Error('expected published entry after publish()')
  const { items: published } = await listEntries(deps.db, null)
  const seo = projectEntrySeo(entry, deps.site)
  const rss = toFeed(published, 'rss', deps.feedMeta)
  const jsonFeed = toFeed(published, 'json', deps.feedMeta)

  return { entry, seo, rss, jsonFeed }
}

describe('blueprint: cms — editorial flow composes auth → content authz → publish → seo/feed', () => {
  let seeded: SeededContent
  let deps: PublishDeps

  beforeEach(async () => {
    seeded = await createContentDb()
    deps = {
      auth: createExampleAuth(ROLES, {
        'tok-editor': { userId: 'editor-1', sessionId: 's-editor', roles: ['editor'] },
        'tok-author': { userId: 'author-2', sessionId: 's-author', roles: ['author'] },
      }),
      db: seeded.db,
      site: SITE,
      feedMeta: FEED_META,
    }
  })

  it('editor with publish capability: creates + publishes → feed + seo reflect title/slug', async () => {
    const res = await runEditorPublish(deps, {
      request: bearer('tok-editor'),
      slug: 'hello-world',
      type: 'post',
      title: 'Hello World',
      body: '<p>Welcome</p>',
    })

    expect(res.entry.status).toBe('published')
    expect(res.entry.title).toBe('Hello World')

    expect(res.rss).toContain('<title>Hello World</title>')
    expect(res.rss).toContain('/post/hello-world')
    expect(res.jsonFeed).toContain('"title":"Hello World"')
    expect(res.jsonFeed).toContain('/post/hello-world')

    expect(res.seo.robots).toBe('index,follow')
    expect(res.seo.canonicalUrl).toBe('https://cms.platform.test/post/hello-world')
    expect(res.seo.sitemapEntry.loc).toBe('https://cms.platform.test/post/hello-world')
    expect(res.seo.jsonLd).toContain('Hello World')
    expect(res.seo.jsonLd).toContain('/post/hello-world')
  })

  it('unauthenticated caller: InvalidSessionError before any content row is written', async () => {
    await expect(
      runEditorPublish(deps, {
        request: stranger,
        slug: 'ghost',
        type: 'post',
        title: 'Ghost',
        body: '',
      }),
    ).rejects.toBeInstanceOf(InvalidSessionError)

    const rows = await seeded.db.select().from(contentEntries)
    expect(rows).toHaveLength(0)
  })

  it('authenticated non-publisher: access-denied on publish, no published row', async () => {
    const actor = await deps.auth.require(bearer('tok-author'), 'author', new Headers())
    const draft = await createEntry(deps.db, actor, { slug: 'draft-only', type: 'post', title: 'Draft Only', body: '' }, options)
    await expect(publish(deps.db, actor, draft.id)).rejects.toMatchObject({ code: 'access-denied' })

    expect((await listEntries(deps.db, null)).items).toHaveLength(0)
    expect((await getEntry(deps.db, actor, { type: 'post', slug: 'draft-only' }))?.status).toBe('draft')
  })
})
