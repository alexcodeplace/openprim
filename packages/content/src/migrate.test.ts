import { sql } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Querier, TransactionalDatabase } from '@openprim/db'
import { createPgliteClient } from '../../db/src/postgres/pglite.js'
import { contentEntries, contentSchema, type ContentSchema } from './schema.js'
import type { Actor } from '@openprim/util/actor'
import { ContentAuthorizationError } from './authz.js'
import { exportContent, importContent, ContentMigrateError } from './migrate.js'
import { pushSchema } from './tables.js'

const editor: Actor = { userId: 'editor-1', capabilities: ['content.export', 'content.import'] }

function sanitize(raw: string): string {
  return raw
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

async function db(): Promise<TransactionalDatabase<ContentSchema>> {
  const db = createPgliteClient({ schema: contentSchema })
  await pushSchema(db)
  return db as unknown as TransactionalDatabase<ContentSchema>
}

async function put(d: Querier<ContentSchema>, slug: string, over: { status?: string; type?: string; body?: string; updatedAt?: Date } = {}) {
  const [e] = await d.insert(contentEntries).values({ slug, type: over.type ?? 'post', title: slug, body: sanitize(over.body ?? 'body'), author: 'editor-1', lastEditedBy: 'editor-1' }).returning()
  if (over.status === 'published') {
    await d.execute(sql`UPDATE content_entries SET status = 'published', published_at = NOW() WHERE id = ${e!.id}`)
  }
  if (over.updatedAt) {
    await d.execute(sql`UPDATE content_entries SET updated_at = ${over.updatedAt} WHERE id = ${e!.id}`)
  }
  return e
}

describe('exportContent', () => {
  let d: Querier<ContentSchema>

  beforeEach(async () => {
    d = await db()
  })

  it('exports every status without a visibility filter', async () => {
    await put(d, 'draft-one', { status: 'draft' })
    await put(d, 'pub-one', { status: 'published' })
    await put(d, 'private-one', { status: 'published' })
    await d.execute(sql`UPDATE content_entries SET visibility = 'private' WHERE slug = 'private-one'`)

    const archive = await exportContent(d, editor)
    expect(archive.version).toBe(1)
    expect(archive.exportedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(archive.entries.map((e) => e.slug).sort()).toEqual(['draft-one', 'private-one', 'pub-one'].sort())
    expect(archive.settings).toBeUndefined()
  })

  it('filters by types when opts.types is set', async () => {
    await put(d, 'page-a', { type: 'page' })
    await put(d, 'post-a', { type: 'post' })
    const archive = await exportContent(d, editor, { types: ['page'] })
    expect(archive.entries.map((e) => e.slug)).toEqual(['page-a'])
  })

  it('needs the right content.export', async () => {
    await put(d, 'secret', { status: 'draft' })
    for (const actor of [{ userId: 'u', capabilities: [] }, { userId: 'u', capabilities: ['content.import'] }]) await expect(exportContent(d, actor)).rejects.toMatchObject({ name: 'PermissionDeniedError' })
  })
})

describe('importContent', () => {
  let d: TransactionalDatabase<ContentSchema>

  beforeEach(async () => {
    d = await db()
  })

  it('round-trips export then merge import', async () => {
    await put(d, 'rt-1')
    await put(d, 'rt-2', { type: 'page' })
    const archive = await exportContent(d, editor)
    await d.delete(contentEntries)
    const result = await importContent(d, editor, archive, { mode: 'merge', sanitize })
    expect(result.imported).toBe(2)
    expect(result.skipped).toBe(0)
    expect(result.conflicts).toEqual([])
    const rows = await d.select().from(contentEntries)
    expect(rows).toHaveLength(2)
  })

  it('merge keeps the newer row and skips an older archive entry', async () => {
    const newer = new Date('2099-01-01T00:00:00.000Z')
    const older = new Date('2000-01-01T00:00:00.000Z')
    await put(d, 'merge-slug', { updatedAt: newer })
    const archive = await exportContent(d, editor)
    archive.entries[0]!.updatedAt = older
    archive.entries[0]!.title = 'stale title'
    const result = await importContent(d, editor, archive, { mode: 'merge', sanitize })
    expect(result.skipped).toBeGreaterThanOrEqual(1)
    const [row] = await d.select().from(contentEntries).where(sql`slug = 'merge-slug'`)
    expect(row).toBeDefined()
    expect(row!.title).not.toBe('stale title')
  })

  it('merge skips invalid entries and reports conflicts', async () => {
    const archive = await exportContent(d, editor)
    archive.entries.push({
      id: '00000000-0000-4000-8000-000000000099',
      slug: 'BAD SLUG',
      type: 'post',
      title: 'x',
      body: '',
      status: 'draft',
      visibility: 'public',
      publishedAt: null,
      author: 'a',
      terms: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const result = await importContent(d, editor, archive, { mode: 'merge', sanitize })
    expect(result.conflicts.some((c) => c.includes('BAD SLUG') || c.includes('post'))).toBe(true)
    expect(result.skipped).toBeGreaterThanOrEqual(1)
    const bad = await d.select().from(contentEntries).where(sql`slug = 'BAD SLUG'`)
    expect(bad).toHaveLength(0)
  })

  it('importContent sanitizes body on restore (never stores raw script)', async () => {
    const calls: string[] = []
    const sanitizeSpy = (raw: string) => {
      calls.push(raw)
      return raw.replace(/<script[\s\S]*?<\/script>/gi, '')
    }
    const archive = {
      version: 1 as const,
      exportedAt: '2026-06-18T00:00:00Z',
      entries: [
        {
          id: undefined as never,
          slug: 'evil',
          type: 'page',
          title: 'x',
          body: '<script>alert(1)</script>safe',
          status: 'draft' as const,
          visibility: 'public' as const,
          publishedAt: null,
          author: 'a',
          terms: [] as import('./model.js').TermRef[],
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    }
    await importContent(d, editor, archive, { mode: 'merge', sanitize: sanitizeSpy })
    const [row] = await d.select().from(contentEntries)
    expect(row).toBeDefined()
    expect(calls.length).toBe(1)
    expect(row!.body).not.toContain('<script>')
  })

  it('replace mode rejects a non-transactional handle (no partial wipe)', async () => {
    const archive = await exportContent(d, editor)
    const querierWithoutTransaction = {
      select: d.select.bind(d),
      insert: d.insert.bind(d),
      update: d.update.bind(d),
      delete: d.delete.bind(d),
      execute: d.execute.bind(d),
    } as Querier<ContentSchema>
    await expect(
      importContent(querierWithoutTransaction, editor, archive, { mode: 'replace', sanitize: (s) => s }),
    ).rejects.toThrow(/TransactionalDatabase/)
  })

  it('replace mode atomically replaces all entries', async () => {
    await put(d, 'old-a')
    await put(d, 'old-b')
    const archive = {
      version: 1 as const,
      exportedAt: new Date().toISOString(),
      entries: [
        {
          id: '00000000-0000-4000-8000-000000000001',
          slug: 'new-only',
          type: 'post',
          title: 'New',
          body: 'clean',
          status: 'draft' as const,
          visibility: 'public' as const,
          publishedAt: null,
          author: 'a',
          terms: [] as import('./model.js').TermRef[],
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    }
    const result = await importContent(d, editor, archive, { mode: 'replace', sanitize })
    expect(result.imported).toBe(1)
    const rows = await d.select().from(contentEntries)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.slug).toBe('new-only')
  })

  it('fails closed when sanitize is missing', async () => {
    const archive = await exportContent(d, editor)
    await expect(
      importContent(d, editor, archive, { mode: 'merge', sanitize: undefined as never }),
    ).rejects.toBeInstanceOf(ContentMigrateError)
  })

  it('maps validation failures to conflicts, not bare throws', async () => {
    const archive = await exportContent(d, editor)
    archive.entries = [{ ...archive.entries[0]!, slug: '' }]
    const result = await importContent(d, editor, archive, { mode: 'merge', sanitize })
    expect(result.conflicts.length).toBeGreaterThan(0)
    expect(result.skipped).toBe(1)
  })

  it('needs the right content.import', async () => {
    await put(d, 'seed-a')
    const archive = await exportContent(d, editor)
    await d.delete(contentEntries)
    for (const actor of [{ userId: 'u', capabilities: [] }, { userId: 'u', capabilities: ['content.export'] }]) {
      await expect(importContent(d, actor, archive, { mode: 'merge', sanitize })).rejects.toMatchObject({ name: 'PermissionDeniedError' })
    }
    expect(await d.select().from(contentEntries)).toHaveLength(0)
  })

  it('admin restore preserves full-fidelity status + author (gate the caller, not the fields)', async () => {
    const archive = {
      version: 1 as const,
      exportedAt: new Date().toISOString(),
      entries: [
        {
          id: '00000000-0000-4000-8000-0000000000aa',
          slug: 'fidelity',
          type: 'post',
          title: 'Kept',
          body: 'clean',
          status: 'published' as const,
          visibility: 'public' as const,
          publishedAt: new Date('2030-01-01T00:00:00.000Z'),
          author: 'original-author',
          terms: [] as import('./model.js').TermRef[],
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    }
    const result = await importContent(d, editor, archive, { mode: 'merge', sanitize })
    expect(result.imported).toBe(1)
    const [row] = await d.select().from(contentEntries).where(sql`slug = 'fidelity'`)
    expect(row!.status).toBe('published')
    expect(row!.author).toBe('original-author')
  })

  it('accepts status trashed on import (round-trip validation floor)', async () => {
    const archive = {
      version: 1 as const,
      exportedAt: new Date().toISOString(),
      entries: [
        {
          id: '00000000-0000-4000-8000-0000000000dd',
          slug: 'trashed-one',
          type: 'post',
          title: 'Trashed',
          body: 'clean',
          status: 'trashed' as const,
          visibility: 'public' as const,
          publishedAt: null,
          author: 'a',
          terms: [] as import('./model.js').TermRef[],
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    }
    const result = await importContent(d, editor, archive, { mode: 'merge', sanitize })
    expect(result.imported).toBe(1)
    expect(result.conflicts).toEqual([])
    const [row] = await d.select().from(contentEntries).where(sql`slug = 'trashed-one'`)
    expect(row!.status).toBe('trashed')
  })

  it('skips an entry with an unknown status literal (validation floor)', async () => {
    const archive = await exportContent(d, editor)
    archive.entries.push({
      id: '00000000-0000-4000-8000-0000000000bb',
      slug: 'bad-status',
      type: 'post',
      title: 'x',
      body: '',
      status: 'leaked' as never,
      visibility: 'public',
      publishedAt: null,
      author: 'a',
      terms: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const result = await importContent(d, editor, archive, { mode: 'merge', sanitize })
    expect(result.conflicts.some((c) => c.includes('status'))).toBe(true)
    const rows = await d.select().from(contentEntries).where(sql`slug = 'bad-status'`)
    expect(rows).toHaveLength(0)
  })

  it('skips an entry with a malformed (non-UUID) id', async () => {
    const archive = await exportContent(d, editor)
    archive.entries.push({
      id: 'not-a-uuid',
      slug: 'bad-id',
      type: 'post',
      title: 'x',
      body: '',
      status: 'draft',
      visibility: 'public',
      publishedAt: null,
      author: 'a',
      terms: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const result = await importContent(d, editor, archive, { mode: 'merge', sanitize })
    expect(result.conflicts.some((c) => c.includes('id'))).toBe(true)
    const rows = await d.select().from(contentEntries).where(sql`slug = 'bad-id'`)
    expect(rows).toHaveLength(0)
  })

  it('replace aborts (no wipe) when ANY entry is invalid — data-loss floor', async () => {
    await put(d, 'keep-me')
    const archive = await exportContent(d, editor)
    archive.entries.push({
      id: '00000000-0000-4000-8000-0000000000cc',
      slug: 'BAD SLUG',
      type: 'post',
      title: 'x',
      body: '',
      status: 'draft',
      visibility: 'public',
      publishedAt: null,
      author: 'a',
      terms: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    await expect(
      importContent(d, editor, archive, { mode: 'replace', sanitize }),
    ).rejects.toBeInstanceOf(ContentMigrateError)
    // the pre-existing row must survive — replace must NOT wipe-then-fail.
    const rows = await d.select().from(contentEntries).where(sql`slug = 'keep-me'`)
    expect(rows).toHaveLength(1)
  })

  it('rejects an archive whose entry count exceeds the cap (DoS floor)', async () => {
    const bloated = {
      version: 1 as const,
      exportedAt: new Date().toISOString(),
      entries: new Array(100_001) as never, // sparse: Array.isArray true, exercises the count cap (not the shape guard)
    }
    await expect(
      importContent(d, editor, bloated, { mode: 'merge', sanitize }),
    ).rejects.toBeInstanceOf(ContentMigrateError)
  })
})

describe('ContentMigrateError', () => {
  it('has a stable name and detail', () => {
    const err = new ContentMigrateError('sanitize required')
    expect(err.name).toBe('ContentMigrateError')
    expect(err.detail).toBe('sanitize required')
    expect(err.message).toContain('sanitize required')
  })
})
