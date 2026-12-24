import { startD1 } from '@tooling/vitest-config/d1'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Querier } from '@openprim/db'
import { createPgliteClient } from '../../db/src/postgres/pglite.js'
import { together } from '../../db/src/one-write.js'
import { createD1Client } from '../../db/src/sqlite/d1.js'
import { formSubmissions, formsSchema, type FormsDb, type FormsSchema } from './schema.js'
import { isPermissionDeniedError } from '@openprim/util/actor'
import { createDbSubmissionStore, deleteSubmission, forgetSenders, getSubmission, listSubmissions, pushSchema, recordSubmission, type SubmissionStore } from './store.js'
import { issueRenderToken } from './antispam.js'
import type { FormDef } from './types.js'

const admin = { userId: 'admin', capabilities: ['forms.read', 'forms.delete'] }

const recForm: FormDef = {
  id: 'contact',
  fields: [{ name: 'email', type: 'email', label: 'Email', required: true }],
  antispam: { honeypot: 'website', minFillMs: 2000 },
}

interface Opened { db: FormsDb; stop(): Promise<void> }
async function postgres(): Promise<Opened> {
  const db = createPgliteClient({ schema: formsSchema })
  return { db, stop: () => db.$client.close() }
}
async function d1(): Promise<Opened> {
  const { binding, stop } = await startD1()
  return { db: createD1Client(binding, { schema: formsSchema }), stop }
}

describe.each([['PostgreSQL', postgres], ['D1', d1]] as const)('submissions on %s', (_name, open) => {
  let db: Querier<FormsSchema>
  let store: SubmissionStore
  let stop: Opened['stop']

  beforeAll(async () => {
    const opened = await open()
    db = opened.db as Querier<FormsSchema>
    stop = opened.stop
    await pushSchema(opened.db)
    await pushSchema(opened.db) // can run again
    store = createDbSubmissionStore(opened.db)
  }, 60_000)
  beforeEach(async () => { await db.delete(formSubmissions) })
  afterAll(() => stop())

  describe('createDbSubmissionStore', () => {
    it('records and reads back a submission', async () => {
      const rec = await store.record({ formId: 'contact', data: { email: 'a@b.co' } })
      expect(rec.id).toBeTruthy()
      expect(rec.createdAt).toMatch(/\d{4}-\d{2}-\d{2}T/)
      const got = await getSubmission(db, admin, 'contact', rec.id)
      expect(got?.data.email).toBe('a@b.co')
    })

    it('IDOR floor: get with the wrong formId returns null', async () => {
      const rec = await store.record({ formId: 'contact', data: { email: 'a@b.co' } })
      const cross = await getSubmission(db, admin, 'other-form', rec.id)
      expect(cross).toBeNull()
    })

    it('list is scoped by formId and excludes spam by default', async () => {
      await store.record({ formId: 'contact', data: { x: '1' } })
      await store.record({ formId: 'contact', data: { x: '2' }, spam: true })
      await store.record({ formId: 'survey', data: { x: '3' } })
      const clean = await listSubmissions(db, admin, 'contact')
      expect(clean.items).toHaveLength(1)
      const withSpam = await listSubmissions(db, admin, 'contact', { includeSpam: true })
      expect(withSpam.items).toHaveLength(2)
    })

    it('saves a message once when it comes twice with one id', async () => {
      const id = crypto.randomUUID(), message = { formId: 'contact', data: { text: 'hi', tags: ['a', 'b'] }, id }
      const [first, second] = await Promise.all([store.record(message), store.record({ ...message, data: { tags: ['a', 'b'], text: 'hi' } })])
      expect([first.id, second.id]).toEqual([id, id])
      expect([first.repeated, second.repeated].filter(Boolean)).toHaveLength(1)
      expect((await listSubmissions(db, admin, 'contact')).items).toHaveLength(1)

      const changed = await store.record({ ...message, data: { text: 'hi again' } })
      expect(changed.id).not.toBe(id)
      expect((await store.record({ ...message, formId: 'survey' })).formId).toBe('survey')
      expect((await getSubmission(db, admin, 'contact', id))?.data.text).toBe('hi')
    })

    it('saves a message again that was taken for spam at first', async () => {
      const message = { formId: 'contact', data: { text: 'hi' }, id: crypto.randomUUID() }
      await store.record({ ...message, spam: true })
      expect(await store.record({ ...message, spam: true })).toMatchObject({ repeated: true })
      const results = await Promise.all([store.record(message), store.record(message)])
      expect(results.map(({ id, spam }) => [id, spam])).toEqual([[message.id, false], [message.id, false]])
      expect(results.filter(({ repeated }) => repeated)).toHaveLength(1)
      expect(await store.record(message)).toMatchObject({ repeated: true, spam: false })
      expect((await listSubmissions(db, admin, 'contact', { includeSpam: true })).items).toHaveLength(1)
    })

    it('forgets who sent an old message, and keeps the message', async () => {
      const meta = { ip: '203.0.113.7', userAgent: 'Browser', ref: 'https://example.com/contact' }
      const { id } = await store.record({ formId: 'contact', data: { text: 'old' }, meta })
      const recent = await store.record({ formId: 'contact', data: { text: 'new' }, meta })
      await db.update(formSubmissions).set({ createdAt: new Date(Date.now() - 31 * 86_400_000) }).where(eq(formSubmissions.id, id))
      await forgetSenders(db, { olderThanDays: 30 })
      expect(await getSubmission(db, admin, 'contact', id)).toMatchObject({ data: { text: 'old' }, meta: { ref: 'https://example.com/contact' } })
      expect((await getSubmission(db, admin, 'contact', id))?.meta).not.toHaveProperty('ip')
      expect((await getSubmission(db, admin, 'contact', recent.id))?.meta).toEqual(meta)
      await expect(forgetSenders(db, { olderThanDays: Number.NaN })).rejects.toBeInstanceOf(RangeError)
    })

    it('deletes a message of its own form, and tells you', async () => {
      const { id } = await store.record({ formId: 'contact', data: { x: '1' } })
      await deleteSubmission(db, admin, 'other-form', id) // another form, so nothing happens
      expect(await getSubmission(db, admin, 'contact', id)).not.toBeNull()
      await expect(deleteSubmission(db, admin, 'contact', id, { onChange: () => [sql`INSERT INTO no_such_table VALUES (1)`] })).rejects.toThrow()
      expect(await getSubmission(db, admin, 'contact', id)).not.toBeNull()
      await db.execute(sql`CREATE TABLE form_log (what text NOT NULL)`)
      await deleteSubmission(db, admin, 'contact', id, { onChange: ({ action, userId }) => [sql`INSERT INTO form_log VALUES (${`${action} ${userId}`})`] })
      expect(await getSubmission(db, admin, 'contact', id)).toBeNull()
      await deleteSubmission(db, admin, 'contact', id, { onChange: () => { throw new Error('nothing happened') } })
      expect(await db.execute(sql`SELECT what FROM form_log`)).toEqual([{ what: 'submission.removed admin' }])
    })

    it('deletes nothing when another change of `together` fails', async () => {
      const { id } = await store.record({ formId: 'contact', data: { x: '1' } })
      await expect(together(db, async (joined) => {
        await deleteSubmission(joined, admin, 'contact', id)
        throw new Error('the other one')
      })).rejects.toThrow('the other one')
      expect(await getSubmission(db, admin, 'contact', id)).not.toBeNull()
      await together(db, (joined) => deleteSubmission(joined, admin, 'contact', id))
      expect(await getSubmission(db, admin, 'contact', id)).toBeNull()
    })

    it('finds nothing with an id or a limit that makes no sense', async () => {
      await store.record({ formId: 'contact', data: { x: '1' } })
      expect(await getSubmission(db, admin, 'contact', 'no-id')).toBeNull()
      await deleteSubmission(db, admin, 'contact', 'no-id')
      for (const limit of [Number.NaN, 1.5, -1]) expect((await listSubmissions(db, admin, 'contact', { limit })).items).toHaveLength(1)
    })

    it('needs a right to read and to delete', async () => {
      const nobody = { userId: 'x', capabilities: ['forms'] }
      for (const attempt of [
        () => listSubmissions(db, nobody, 'contact'), () => getSubmission(db, nobody, 'contact', 'x'),
        () => deleteSubmission(db, { userId: 'x', capabilities: ['forms.read'] }, 'contact', 'x'),
      ]) await expect(attempt()).rejects.toSatisfy(isPermissionDeniedError)
    })
  })

  describe('list paging', () => {
    async function pageAll(limit: number) {
      const ids: string[] = []
      let cursor: string | null = null
      let pages = 0
      do {
        const page = await listSubmissions(db, admin, 'contact', { limit, cursor })
        ids.push(...page.items.map((i) => i.id))
        cursor = page.nextCursor
        pages++
      } while (cursor && pages < 10)
      return { ids, pages }
    }

    it('returns all 5 rows sharing one createdAt across 3 pages of 2, with no duplicates', async () => {
      const at = new Date('2026-06-01T12:00:00.000Z')
      await db.insert(formSubmissions).values(
        Array.from({ length: 5 }, (_, i) => ({ formId: 'contact', data: { n: String(i) }, createdAt: at })),
      )
      const { ids, pages } = await pageAll(2)
      expect(pages).toBe(3)
      expect(ids).toHaveLength(5)
      expect(new Set(ids).size).toBe(5)
    })

    it('orders newest first across pages when createdAt differs', async () => {
      const base = Date.parse('2026-06-01T12:00:00.000Z')
      await db.insert(formSubmissions).values(
        [0, 1, 1, 2, 3].map((offset, i) => ({
          formId: 'contact',
          data: { n: String(i) },
          createdAt: new Date(base + offset),
        })),
      )
      const { ids } = await pageAll(2)
      const rows = await Promise.all(ids.map((id) => getSubmission(db, admin, 'contact', id)))
      const times = rows.map((r) => Date.parse(r!.createdAt))
      expect(times).toEqual([...times].sort((a, b) => b - a))
      expect(new Set(ids).size).toBe(5)
    })

    it('rejects a malformed cursor with RangeError', async () => {
      for (const cursor of ['', 'not-a-cursor', '1', 'a'.repeat(129), new Date().toISOString(), btoa('2026-01-01|x'), btoa(`+275760-01-01T00:00:00.000Z|${crypto.randomUUID()}`), btoa(`0000-01-01T00:00:00.000Z|${crypto.randomUUID()}`)]) {
        await expect(listSubmissions(db, admin, 'contact', { cursor })).rejects.toBeInstanceOf(RangeError)
      }
    })
  })

  describe('recordSubmission', () => {
    it('validation failure => Result error, NOTHING stored', async () => {
      const r = await recordSubmission({
        form: recForm,
        raw: { email: 'bad' },
        store,
        antispam: { now: 5000, secret: 's', renderToken: await issueRenderToken('s', 0) },
      })
      expect(r.ok).toBe(false)
      const list = await listSubmissions(db, admin, 'contact', { includeSpam: true })
      expect(list.items).toHaveLength(0)
    })

    it('clean submission => stored with spam=false', async () => {
      const r = await recordSubmission({
        form: recForm,
        raw: { email: 'a@b.co' },
        store,
        antispam: { now: 5000, secret: 's', renderToken: await issueRenderToken('s', 0), ip: '1.2.3.4' },
      })
      expect(r.ok).toBe(true)
      if (r.ok) {
        expect(r.value.spam).toBe(false)
        expect(r.value.data.email).toBe('a@b.co')
        expect(r.value.meta?.ip).toBe('1.2.3.4')
      }
    })

    it('SECURITY: oversized host-supplied meta is truncated to the 2000-char cap', async () => {
      // pins the security-guard META_MAX fix: ip/userAgent/ref are attacker-influenced and
      // persisted — an unbounded value is a storage-amplification DoS vector. Cap = 2000.
      const huge = 'u'.repeat(5000)
      const r = await recordSubmission({
        form: recForm,
        raw: { email: 'a@b.co' },
        store,
        antispam: { now: 5000, secret: 's', renderToken: await issueRenderToken('s', 0), userAgent: huge, ref: huge },
      })
      expect(r.ok).toBe(true)
      const got = r.ok ? await getSubmission(db, admin, 'contact', r.value.id) : null
      expect(got?.meta?.userAgent?.length).toBe(2000)
      expect(got?.meta?.ref?.length).toBe(2000)
    })

    it('spam (honeypot) => QUARANTINED not lost: stored with spam=true', async () => {
      const r = await recordSubmission({
        form: recForm,
        raw: { email: 'a@b.co', website: 'bot-filled' },
        store,
        antispam: { now: 5000, secret: 's', renderToken: await issueRenderToken('s', 0) },
      })
      expect(r.ok).toBe(true)
      if (r.ok) expect(r.value.spam).toBe(true)
      // data-loss floor: it IS in the store, flagged
      const withSpam = await listSubmissions(db, admin, 'contact', { includeSpam: true })
      expect(withSpam.items).toHaveLength(1)
      const cleanOnly = await listSubmissions(db, admin, 'contact')
      expect(cleanOnly.items).toHaveLength(0)
    })
  })
})
