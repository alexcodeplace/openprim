import { PGlite } from '@electric-sql/pglite'
import { startD1 } from '@tooling/vitest-config/d1'
import { sql } from 'drizzle-orm'
import { pgTable, text } from 'drizzle-orm/pg-core'
import { drizzle } from 'drizzle-orm/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Querier } from '@openprim/db'
import { createD1Client } from '@openprim/db/sqlite/d1'
import { CommentAuthzError, CommentNotFoundError, CommentSanitizationError, CommentValidationError } from './errors.js'
import { post, list, listForModeration, getById, edit, setStatus, remove, removeTarget, count } from './store.js'
import { moderate } from './moderation.js'
import { pushSchema } from './migrate.js'
import { comments, commentsSchema, type CommentsDb, type CommentsSchema } from './schema.js'
import type { Actor, Comment, CommentStatus, CommentTarget, Page } from './types.js'

type Db = Querier<CommentsSchema>

// Deterministic fake sanitizer: strips <script>...</script> and angle brackets
function sanitize(raw: string): string {
  return raw
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

const target: CommentTarget = { type: 'post', id: 'p1' }
const author: Actor = { id: 'u1' }
const moderator: Actor = { id: 'moderatorView', canModerate: true }
const stranger: Actor = { id: 'u2' }

interface Opened { db: CommentsDb; stop(): Promise<void> }
async function postgres(): Promise<Opened> {
  const client = new PGlite()
  return { db: drizzle(client, { schema: commentsSchema }) as unknown as Db, stop: () => client.close() }
}
async function d1(): Promise<Opened> {
  const { binding, stop } = await startD1()
  // An app has one client, for the tables of all its packages.
  const schema = { ...commentsSchema, members: pgTable('members', { id: text('id').primaryKey() }) }
  return { db: createD1Client(binding, { schema }), stop }
}

describe.each([['PostgreSQL', postgres], ['D1', d1]] as const)('comments on %s', (_name, open) => {
  let db: CommentsDb
  let stop: Opened['stop']

  beforeAll(async () => {
    ({ db, stop } = await open())
    await pushSchema(db)
    await pushSchema(db) // can run again
  }, 60_000)
  beforeEach(async () => { await (db as Db).delete(comments) })
  afterAll(() => stop())

  describe('store — full Gate-3 behavioral contract', () => {
    // ── post → list round-trip ──────────────────────────────────────────────
    it('post→list round-trip with stored depth (top-level depth=0)', async () => {
      const ref = await post(db, { target, author: { kind: 'user', userId: 'u1' }, body: 'hello' }, author, sanitize)
      expect(ref.id).toBeTruthy()
      expect(ref.target).toEqual(target)

      // default list: published only — comment is pending; list as moderator to see it
      const page = await list(db, target, { status: 'pending' }, moderator)
      expect(page.items).toHaveLength(1)
      expect(page.items[0]!.depth).toBe(0)
      expect(page.items[0]!.body).toBe('hello')
      expect(page.items[0]!.status).toBe('pending')
    })

    // ── thread nesting + depth-cap ─────────────────────────────────────────
    it('thread nesting stores depth at insert; depth capped at 5', async () => {
      let parentId: string | null = null
      const ids: string[] = []
      // Create 7 levels deep; depth should cap at 5
      for (let i = 0; i < 7; i++) {
        const ref = await post(
          db,
          { target, author: { kind: 'user', userId: 'u1' }, body: `level ${i}`, parentId: parentId ?? undefined },
          author,
          sanitize,
        )
        ids.push(ref.id)
        parentId = ref.id
      }

      const page = await list(db, target, { status: 'pending' }, moderator)
      const depths = page.items.map((c) => c.depth)
      expect(depths[0]).toBe(0)
      expect(depths[1]).toBe(1)
      expect(depths[2]).toBe(2)
      expect(depths[3]).toBe(3)
      expect(depths[4]).toBe(4)
      expect(depths[5]).toBe(5) // capped
      expect(depths[6]).toBe(5) // capped
    })

    // ── moderation default = pending ───────────────────────────────────────
    it('new comment defaults to pending even without initialStatus', async () => {
      const ref = await post(db, { target, author: { kind: 'user', userId: 'u1' }, body: 'hi' }, author, sanitize)
      const c = await getById(db, ref.id, moderator)
      expect(c!.status).toBe('pending')
    })

    it('non-moderator passing initialStatus=published → CommentAuthzError', async () => {
      await expect(
        post(
          db,
          { target, author: { kind: 'user', userId: 'u1' }, body: 'hi', initialStatus: 'published' },
          author,
          sanitize,
        ),
      ).rejects.toThrow(CommentAuthzError)
    })

    it('moderator can set initialStatus=published', async () => {
      const ref = await post(
        db,
        { target, author: { kind: 'user', userId: 'moderatorView' }, body: 'hi', initialStatus: 'published' },
        moderator,
        sanitize,
      )
      const c = await getById(db, ref.id, moderator)
      expect(c!.status).toBe('published')
    })

    // ── setStatus gated on canModerate ────────────────────────────────────
    it('setStatus approve/spam/trash gated on canModerate', async () => {
      const ref = await post(db, { target, author: { kind: 'user', userId: 'u1' }, body: 'hi' }, author, sanitize)
      await expect(setStatus(db, ref.id, 'published', author)).rejects.toThrow(CommentAuthzError)
      await setStatus(db, ref.id, 'published', moderator)
      const c = await getById(db, ref.id, moderator)
      expect(c!.status).toBe('published')
    })

    // ── IDOR: non-author non-moderator cannot edit/remove ─────────────────
    it('non-author non-moderator cannot edit', async () => {
      const ref = await post(db, { target, author: { kind: 'user', userId: 'u1' }, body: 'mine' }, author, sanitize)
      await expect(edit(db, ref.id, 'hacked', stranger, sanitize)).rejects.toThrow(CommentAuthzError)
    })

    it('non-author non-moderator cannot remove', async () => {
      const ref = await post(db, { target, author: { kind: 'user', userId: 'u1' }, body: 'mine' }, author, sanitize)
      await expect(remove(db, ref.id, stranger)).rejects.toThrow(CommentAuthzError)
    })

    it('guest-authored comment: only moderator can edit/remove', async () => {
      const ref = await post(
        db,
        { target, author: { kind: 'guest', name: 'Alice', email: 'a@ex.com' }, body: 'guest post' },
        null,
        sanitize,
      )
      // Even the same-id actor cannot modify a guest comment (no identity match)
      await expect(edit(db, ref.id, 'hack', author, sanitize)).rejects.toThrow(CommentAuthzError)
      await expect(remove(db, ref.id, author)).rejects.toThrow(CommentAuthzError)
      // Moderator can
      await expect(edit(db, ref.id, 'moderatorView edit', moderator, sanitize)).resolves.not.toThrow()
    })

    // ── stored-XSS: sanitize is mandatory and effective ───────────────────
    it('XSS: <script> body returns sanitized bodyHtml', async () => {
      const ref = await post(
        db,
        { target, author: { kind: 'user', userId: 'u1' }, body: 'hi<script>alert(1)</script>' },
        author,
        sanitize,
      )
      const c = await getById(db, ref.id, moderator)
      expect(c!.bodyHtml).not.toContain('<script>')
      expect(c!.body).toContain('<script>') // raw body preserved for re-edit
    })

    it('missing sanitize → CommentSanitizationError', async () => {
      await expect(
        post(db, { target, author: { kind: 'user', userId: 'u1' }, body: 'hi' }, author, undefined),
      ).rejects.toThrow(CommentSanitizationError)
    })

    it('non-function sanitize → CommentSanitizationError', async () => {
      await expect(
        post(db, { target, author: { kind: 'user', userId: 'u1' }, body: 'hi' }, author, 'not-a-fn' as never),
      ).rejects.toThrow(CommentSanitizationError)
    })

    // ── edit re-sanitizes + bumps editedAt ────────────────────────────────
    it('edit re-sanitizes bodyHtml and bumps editedAt', async () => {
      const ref = await post(db, { target, author: { kind: 'user', userId: 'u1' }, body: 'original' }, author, sanitize)
      const before = await getById(db, ref.id, moderator)
      expect(before!.editedAt).toBeNull()

      await edit(db, ref.id, 'updated<script>evil</script>', author, sanitize)
      const after = await getById(db, ref.id, moderator)
      expect(after!.body).toBe('updated<script>evil</script>')
      expect(after!.bodyHtml).not.toContain('<script>')
      expect(after!.editedAt).not.toBeNull()
    })

    // ── guest-email redaction ─────────────────────────────────────────────
    it('refuses a comment in another user\'s name', async () => {
      const asU1 = { target, author: { kind: 'user' as const, userId: 'u1' }, body: 'hi' }
      await expect(post(db, asU1, stranger, sanitize)).rejects.toThrow(CommentAuthzError)
      await expect(post(db, asU1, null, sanitize)).rejects.toThrow(CommentAuthzError)
      await expect(post(db, asU1, moderator, sanitize)).resolves.toMatchObject({ target })
    })

    it('refuses a guest link that runs code, and hides one stored earlier', async () => {
      const guest = (url: string) => ({ target, author: { kind: 'guest' as const, name: 'Bob', url }, body: 'hey' })
      for (const url of ['javascript:alert(1)', ' JaVaScRiPt:alert(1)', 'java\nscript:alert(1)', 'data:text/html,x']) {
        await expect(post(db, guest(url), null, sanitize)).rejects.toMatchObject({ field: 'author.url' })
      }
      const ref = await post(db, guest('https://bob.example'), null, sanitize)
      await (db as Db).update(comments).set({ authorUrl: 'javascript:alert(1)' }).where(sql`id = ${ref.id}`)
      await setStatus(db, ref.id, 'published', moderator)
      expect((await getById(db, ref.id))!.author).toEqual({ kind: 'guest', name: 'Bob' })
    })

    it('guest email redacted from public read; url retained', async () => {
      const ref = await post(
        db,
        {
          target,
          author: { kind: 'guest', name: 'Bob', email: 'bob@secret.com', url: 'https://bob.example' },
          body: 'hey',
        },
        null,
        sanitize,
      )
      // Public read (no actor)
      await setStatus(db, ref.id, 'published', moderator)
      const pub = await getById(db, ref.id)
      expect(pub!.author).toEqual({ kind: 'guest', name: 'Bob', url: 'https://bob.example' })
      expect(JSON.stringify(pub!.author)).not.toContain('bob@secret.com')

      // Moderator read has email
      const moderatorView = await getById(db, ref.id, moderator)
      expect((moderatorView!.author as { email?: string }).email).toBe('bob@secret.com')
    })

    // ── delete-parent-with-children TOMBSTONES ─────────────────────────────
    it('delete parent with children tombstones; child still resolves parentId', async () => {
      const parent = await post(
        db,
        { target, author: { kind: 'user', userId: 'u1' }, body: 'parent' },
        author,
        sanitize,
      )
      await post(
        db,
        { target, author: { kind: 'user', userId: 'u2' }, body: 'child', parentId: parent.id },
        { id: 'u2' },
        sanitize,
      )

      // Publish parent so author can remove (author does the remove — still authz'd)
      await setStatus(db, parent.id, 'published', moderator)
      await remove(db, parent.id, author)

      // Parent tombstoned
      const tombstone = await getById(db, parent.id, moderator)
      expect(tombstone).not.toBeNull()
      expect(tombstone!.body).toBe('')
      expect(tombstone!.bodyHtml).toBe('')
      expect(tombstone!.status).toBe('trashed')

      // Child still resolves parentId
      const page = await list(db, target, { status: 'pending' }, moderator)
      const child = page.items.find((c) => c.parentId === parent.id)
      expect(child).toBeDefined()
      expect(child!.body).toBe('child')
    })

    it('delete leaf hard-deletes (no tombstone)', async () => {
      const ref = await post(db, { target, author: { kind: 'user', userId: 'u1' }, body: 'leaf' }, author, sanitize)
      await setStatus(db, ref.id, 'published', moderator)
      await remove(db, ref.id, author)
      const c = await getById(db, ref.id, moderator)
      expect(c).toBeNull()
    })

    it('removes a comment also when a reply to it arrives at the same moment', async () => {
      for (let round = 0; round < 5; round++) {
        const parent = await post(db, { target, author: { kind: 'user', userId: 'u1' }, body: 'parent' }, author, sanitize)
        const reply = { target, parentId: parent.id, author: { kind: 'user' as const, userId: 'u2' }, body: 'reply' }
        const [removed, replied] = await Promise.allSettled([remove(db, parent.id, author), post(db, reply, stranger, sanitize)])
        expect(removed).toMatchObject({ status: 'fulfilled' })
        const left = await getById(db, parent.id, moderator)
        if (replied.status === 'fulfilled') expect(left).toMatchObject({ body: '', status: 'trashed' })
        else expect(left).toBeNull()
      }
    })

    // ── body-length validation ─────────────────────────────────────────────
    it('body > MAX_BODY_LEN → CommentValidationError', async () => {
      const longBody = 'x'.repeat(10_001)
      await expect(
        post(db, { target, author: { kind: 'user', userId: 'u1' }, body: longBody }, author, sanitize),
      ).rejects.toThrow(CommentValidationError)
    })

    // ── keyset pagination item parity ─────────────────────────────────────
    it('cursor-walked multi-page list deep-equals single limit=all list', async () => {
      // Insert 15 published comments (moderator initialStatus)
      for (let i = 0; i < 15; i++) {
        await post(
          db,
          { target, author: { kind: 'user', userId: 'u1' }, body: `comment ${i}`, initialStatus: 'published' },
          moderator,
          sanitize,
          {},
        )
      }

      // Get all published in one shot (limit=200)
      const allPage = await list(db, target, { limit: 200, status: 'published' }, moderator)
      const allItems = allPage.items
      expect(allItems.length).toBe(15)

      // Walk pages with limit=5
      const walked: typeof allItems = []
      let cursor: string | null = null
      do {
        const page = await list(
          db,
          target,
          { limit: 5, status: 'published', ...(cursor ? { cursor } : {}) },
          moderator,
        )
        walked.push(...page.items)
        cursor = page.nextCursor
      } while (cursor)

      // Deep item-parity — NOT just id/nextCursor equality.
      expect(walked).toEqual(allItems)
    })

    // ── count ──────────────────────────────────────────────────────────────
    it('count returns published-only count', async () => {
      const ref1 = await post(db, { target, author: { kind: 'user', userId: 'u1' }, body: 'a', initialStatus: 'published' }, moderator, sanitize)
      await post(db, { target, author: { kind: 'user', userId: 'u1' }, body: 'b' }, author, sanitize)
      const n = await count(db, target)
      expect(n).toBe(1)
    })

    // ── cross-target parent validation ─────────────────────────────────────
    it('parent from different target → CommentValidationError', async () => {
      const other: CommentTarget = { type: 'page', id: 'pg1' }
      const ref = await post(db, { target: other, author: { kind: 'user', userId: 'u1' }, body: 'other' }, author, sanitize)
      await expect(
        post(db, { target, parentId: ref.id, author: { kind: 'user', userId: 'u1' }, body: 'child' }, author, sanitize),
      ).rejects.toThrow(CommentValidationError)
    })

    // ── getById returns null for missing ──────────────────────────────────
    it('getById returns null for non-existent id', async () => {
      expect(await getById(db, 'no-such-id')).toBeNull()
    })

    it('getById gives everybody published comments, authors their own and moderators all', async () => {
      const own = await post(db, { target, author: { kind: 'user', userId: 'u1' }, body: 'mine' }, author, sanitize)
      const guest = await post(db, { target, author: { kind: 'guest', name: 'Bob' }, body: 'hey' }, null, sanitize)
      for (const status of ['pending', 'published', 'spam', 'trashed'] as const) {
        const seenBy = async (id: string, actor?: Actor) => (await getById(db, id, actor))?.status ?? null
        for (const { id } of [own, guest]) {
          await setStatus(db, id, status, moderator)
          for (const actor of [undefined, stranger]) expect(await seenBy(id, actor)).toBe(status === 'published' ? status : null)
          expect(await seenBy(id, moderator)).toBe(status)
        }
        expect(await seenBy(own.id, author)).toBe(status)
        expect(await seenBy(guest.id, author)).toBe(status === 'published' ? status : null)
      }
    })

    it('an edited comment waits for review again, unless a moderator edited it', async () => {
      const ref = await post(db, { target, author: { kind: 'user', userId: 'u1' }, body: 'first' }, author, sanitize)
      const after = async (status: CommentStatus, actor: Actor) => {
        await setStatus(db, ref.id, status, moderator)
        await edit(db, ref.id, 'changed', actor, sanitize)
        return (await getById(db, ref.id, moderator))!.status
      }
      expect(await after('published', author)).toBe('pending')
      expect(await after('published', moderator)).toBe('published')
      for (const status of ['pending', 'spam', 'trashed'] as const) expect(await after(status, author)).toBe(status)
    })

    // ── list: default path returns published-only; guest-email redaction in list ──
    it("list default (no status/actor) returns published-only, guest-email redacted from list", async () => {
      // Post a published guest comment with email+url
      await post(db, { target, author: { kind: "guest", name: "Alice", email: "alice@secret.com", url: "https://alice.dev" }, body: "pub", initialStatus: "published" }, moderator, sanitize)
      // Post a pending comment — must NOT appear in default list
      await post(db, { target, author: { kind: "user", userId: "u1" }, body: "pend" }, author, sanitize)

      // No actor, no status — defaults to published
      const page = await list(db, target)
      expect(page.items).toHaveLength(1)
      const c = page.items[0]!
      // guest email redacted even with no actor
      expect(JSON.stringify(c.author)).not.toContain("alice@secret.com")
      // url is public
      expect(JSON.stringify(c.author)).toContain("https://alice.dev")
    })

    it("list status:[] (degenerate) never widens visibility — public sees published-only", async () => {
      // Seed one published + one pending under the same target.
      await post(db, { target, author: { kind: "user", userId: "u1" }, body: "pub", initialStatus: "published" }, moderator, sanitize)
      await post(db, { target, author: { kind: "user", userId: "u1" }, body: "pend" }, author, sanitize)

      // A non-moderator forwarding an empty status array must NOT receive pending/trashed rows
      // and must NOT throw — it collapses to the safe public default.
      const page = await list(db, target, { status: [] })
      expect(page.items).toHaveLength(1)
      expect(page.items[0]!.status).toBe("published")
      expect(page.items.some((c) => c.status === "pending")).toBe(false)
    })

    it("list non-published status without canModerate → CommentAuthzError", async () => {
      await expect(
        list(db, target, { status: "pending" }, author),
      ).rejects.toThrow(CommentAuthzError)
      // no actor at all also rejects
      await expect(
        list(db, target, { status: "pending" }),
      ).rejects.toThrow(CommentAuthzError)
    })
  })

  describe('listForModeration — cross-target moderation queue', () => {
    it('returns pending comments across ALL targets (cross-target)', async () => {
      await post(db, { target: { type: 't', id: 'A' }, author: { kind: 'guest', name: 'a' }, body: 'on A' }, null, sanitize)
      await post(db, { target: { type: 't', id: 'B' }, author: { kind: 'guest', name: 'b' }, body: 'on B' }, null, sanitize)
      const page = await listForModeration(db, {}, moderator)
      const ids = page.items.map((c) => `${c.target.id}`)
      expect(ids.sort()).toEqual(['A', 'B'])
    })

    it('defaults to status=pending — published comments do NOT appear', async () => {
      await post(db, { target: { type: 't', id: 'A' }, author: { kind: 'user', userId: 'm' }, body: 'pub', initialStatus: 'published' }, moderator, sanitize)
      await post(db, { target: { type: 't', id: 'B' }, author: { kind: 'guest', name: 'g' }, body: 'pend' }, null, sanitize)
      const page = await listForModeration(db, {}, moderator)
      expect(page.items).toHaveLength(1)
      expect(page.items[0]!.status).toBe('pending')
    })

    it('filters by an explicit status across targets (spam)', async () => {
      await post(db, { target: { type: 't', id: 'A' }, author: { kind: 'user', userId: 'm' }, body: 's', initialStatus: 'spam' }, moderator, sanitize)
      await post(db, { target: { type: 't', id: 'B' }, author: { kind: 'guest', name: 'g' }, body: 'p' }, null, sanitize)
      const page = await listForModeration(db, { status: 'spam' }, moderator)
      expect(page.items.every((c) => c.status === 'spam')).toBe(true)
      expect(page.items).toHaveLength(1)
    })

    it('FAIL-CLOSED: a non-moderator actor throws CommentAuthzError (even though pending exist)', async () => {
      await post(db, { target: { type: 't', id: 'A' }, author: { kind: 'guest', name: 'g' }, body: 'x' }, null, sanitize)
      await expect(listForModeration(db, {}, author)).rejects.toBeInstanceOf(CommentAuthzError)
    })

    it('FAIL-CLOSED: even a published-only query requires canModerate', async () => {
      await expect(listForModeration(db, { status: 'published' }, author)).rejects.toBeInstanceOf(CommentAuthzError)
    })

    it('empty status array collapses to pending (never widens)', async () => {
      await post(db, { target: { type: 't', id: 'A' }, author: { kind: 'user', userId: 'm' }, body: 'pub', initialStatus: 'published' }, moderator, sanitize)
      await post(db, { target: { type: 't', id: 'B' }, author: { kind: 'guest', name: 'g' }, body: 'pend' }, null, sanitize)
      const page = await listForModeration(db, { status: [] }, moderator)
      expect(page.items.every((c) => c.status === 'pending')).toBe(true)
      expect(page.items).toHaveLength(1)
    })

    it('keyset-paginates cross-target without skip/dupe (newest-first default)', async () => {
      await post(db, { target: { type: 't', id: 'A' }, author: { kind: 'guest', name: '1' }, body: '1' }, null, sanitize)
      await post(db, { target: { type: 't', id: 'B' }, author: { kind: 'guest', name: '2' }, body: '2' }, null, sanitize)
      await post(db, { target: { type: 't', id: 'A' }, author: { kind: 'guest', name: '3' }, body: '3' }, null, sanitize)
      const seen: string[] = []
      let cursor: string | null | undefined
      do {
        const page: Page<Comment> = await listForModeration(db, { limit: 1, cursor: cursor ?? undefined }, moderator)
        seen.push(...page.items.map((c) => c.body))
        cursor = page.nextCursor
      } while (cursor)
      expect(seen).toEqual(['3', '2', '1'])
      expect(new Set(seen).size).toBe(3)
    })

    it('exposes guest email to the moderator (canModerate by construction)', async () => {
      await post(db, { target: { type: 't', id: 'A' }, author: { kind: 'guest', name: 'g', email: 'g@x.io' }, body: 'x' }, null, sanitize)
      const page = await listForModeration(db, {}, moderator)
      const a = page.items[0]!.author
      expect(a.kind === 'guest' && a.email).toBe('g@x.io')
    })
  })

  it('counts with the list when asked', async () => {
    for (let i = 0; i < 3; i++) await post(db, { target, author: { kind: 'user', userId: 'u1' }, body: `c${i}`, initialStatus: 'published' }, moderator, sanitize)
    await post(db, { target, author: { kind: 'user', userId: 'u1' }, body: 'waiting' }, author, sanitize)
    const first = await list(db, target, { limit: 2, withTotal: true })
    expect([first.items.length, first.total]).toEqual([2, 3])
    expect(await list(db, target, { limit: 2, cursor: first.nextCursor!, withTotal: true })).toMatchObject({ items: [{ body: 'c2' }], total: 3 })
    expect(await list(db, target)).not.toHaveProperty('total')
    expect((await listForModeration(db, { withTotal: true }, moderator)).total).toBe(1)
  })

  it('deletes everything on a record, replies too', async () => {
    const parent = await post(db, { target, author: { kind: 'user', userId: 'u1' }, body: 'parent' }, author, sanitize)
    await post(db, { target, parentId: parent.id, author: { kind: 'user', userId: 'u1' }, body: 'reply' }, author, sanitize)
    const kept = await post(db, { target: { type: 'post', id: 'other' }, author: { kind: 'user', userId: 'u1' }, body: 'kept' }, author, sanitize)
    await expect(removeTarget(db, target, author)).rejects.toBeInstanceOf(CommentAuthzError)
    await removeTarget(db, target, moderator)
    expect((await listForModeration(db, {}, moderator)).items.map(({ id }) => id)).toEqual([kept.id])
  })

  describe('the condition of the host', () => {
    const scope = sql`${comments.targetId} <> 'p2'`
    const other: CommentTarget = { type: 'post', id: 'p2' }
    const publish = (on: CommentTarget) => post(db, { target: on, author: { kind: 'user', userId: 'u1' }, body: 'hi', initialStatus: 'published' }, moderator, sanitize)

    it('limits every read and change', async () => {
      const inside = await publish(target), outside = await publish(other)
      expect((await list(db, target, {}, undefined, { scope })).items.map(({ id }) => id)).toEqual([inside.id])
      expect((await list(db, other, {}, undefined, { scope })).items).toEqual([])
      expect([await count(db, target, { scope }), await count(db, other, { scope })]).toEqual([1, 0])
      expect((await listForModeration(db, { status: 'published' }, moderator, { scope })).items.map(({ id }) => id)).toEqual([inside.id])
      expect(await getById(db, outside.id, moderator, { scope })).toBeNull()

      for (const change of [
        () => edit(db, outside.id, 'changed', moderator, sanitize, { scope }),
        () => setStatus(db, outside.id, 'spam', moderator, { scope }),
        () => remove(db, outside.id, moderator, { scope }),
        () => moderate(db, outside.id, { classify: async () => ({ status: 'spam' }) }, moderator, { scope }),
      ]) await expect(change()).rejects.toBeInstanceOf(CommentNotFoundError)
      const reply = { target: other, parentId: outside.id, author: { kind: 'user' as const, userId: 'u1' }, body: 'reply' }
      await expect(post(db, reply, author, sanitize, { scope })).rejects.toBeInstanceOf(CommentValidationError)
      expect(await getById(db, outside.id)).toMatchObject({ body: 'hi', status: 'published' })
    })

    it('is refused when it is not SQL', async () => {
      await expect(list(db, target, {}, undefined, { scope: { tenant: 'a' } as never })).rejects.toMatchObject({ field: 'scope' })
    })
  })

  it('stores the verdict of a classifier', async () => {
    const ref = await post(db, { target, author: { kind: 'guest', name: 'Bob' }, body: 'hey' }, null, sanitize)
    expect(await moderate(db, ref.id, { classify: async () => ({ status: 'published' }) }, moderator)).toMatchObject({ id: ref.id, status: 'published' })
    expect(await count(db, target)).toBe(1)
  })
})
