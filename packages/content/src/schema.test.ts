import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { taxonomyAssignments, taxonomyTerms } from '@openprim/taxonomy/schema'
import { pglite } from '../../db/src/postgres/pglite.js'
import { listEntries } from './entries.js'
import { moveOldContent } from './move-old-content.js'
import { contentEntries, contentSchema } from './schema.js'
import { pushSchema } from './tables.js'

const first = { slug: 'a', type: 'post', title: 'T', author: 'u1', lastEditedBy: 'u1' }

describe('content schema', () => {
  it('fills in the defaults, gives an address once per type, and has the tables of the terms', async () => {
    const db = pglite(contentSchema)
    await pushSchema(db as never)
    const [entry] = await db.insert(contentEntries).values(first).returning()
    expect(entry).toMatchObject({ status: 'draft', visibility: 'public', body: '', publishedAt: null })
    await expect(db.insert(contentEntries).values(first)).rejects.toThrow()

    const [term] = await db.insert(taxonomyTerms).values({ taxonomy: 'tag', slug: 'news', name: 'News' }).returning()
    await db.insert(taxonomyAssignments).values({ entityType: 'content', entityId: entry!.id, termId: term!.id })
    expect(await db.select().from(taxonomyAssignments)).toHaveLength(1)
  })

  it('adds what a table of an earlier version does not have', async () => {
    const db = pglite(contentSchema)
    await db.$client.exec(`CREATE TABLE content_entries (id uuid PRIMARY KEY, slug text NOT NULL, type text NOT NULL, title text NOT NULL, body text NOT NULL DEFAULT '',
      status text NOT NULL DEFAULT 'draft', published_at timestamptz(3), author text NOT NULL, created_at timestamptz(3) NOT NULL DEFAULT now(), updated_at timestamptz(3) NOT NULL DEFAULT now());
      INSERT INTO content_entries (id, slug, type, title, author) VALUES ('00000000-0000-4000-8000-000000000001', 'old', 'post', 'Old', 'writer')`)
    await pushSchema(db as never)
    expect(await db.select().from(contentEntries)).toMatchObject([{ slug: 'old', visibility: 'public', lastEditedBy: 'writer', typeDefinitionRevision: 1 }])

    // Until the types are there, the content does not just look empty.
    await expect(listEntries(db as never, null)).rejects.toThrow('moveOldContent')
    await expect(moveOldContent(db as never)).rejects.toThrow("key: 'post'")
    await expect(listEntries(db as never, null)).rejects.toThrow('moveOldContent')
    await moveOldContent(db as never, { types: [{ key: 'post', name: 'Post', public: true }] })
    await db.execute(sql`UPDATE content_entries SET status = 'published'`)
    expect((await listEntries(db as never, null)).items).toMatchObject([{ slug: 'old', type: 'post' }])
  })
})
