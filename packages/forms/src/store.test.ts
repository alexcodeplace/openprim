import { startD1 } from '@tooling/vitest-config/d1'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Querier } from '@openprim/db'
import { createPgliteClient } from '../../db/src/postgres/pglite.js'
import { createD1Client } from '../../db/src/sqlite/d1.js'
import { formSubmissions, formsSchema, type FormsDb, type FormsSchema } from './schema.js'
import { createDbSubmissionStore, forgetSenders, pushSchema, recordSubmission, type SubmissionStore } from './store.js'
import { issueRenderToken } from './antispam.js'
import type { FormDef } from './types.js'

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
      const got = await store.get('contact', rec.id)
      expect(got?.data.email).toBe('a@b.co')
    })

    it('IDOR floor: get with the wrong formId returns null', async () => {
      const rec = await store.record({ formId: 'contact', data: { email: 'a@b.co' } })
      const cross = await store.get('other-form', rec.id)
      expect(cross).toBeNull()
    })

    it('list is scoped by formId and excludes spam by default', async () => {
      await store.record({ formId: 'contact', data: { x: '1' } })
      await store.record({ formId: 'contact', data: { x: '2' }, spam: true })
      await store.record({ formId: 'survey', data: { x: '3' } })
      const clean = await store.list('contact')
      expect(clean.items).toHaveLength(1)
      const withSpam = await store.list('contact', { includeSpam: true })
      expect(withSpam.items).toHaveLength(2)
    })

    it('saves a message once when it comes twice with one id', async () => {
      const id = crypto.randomUUID(), message = { formId: 'contact', data: { text: 'hi', tags: ['a', 'b'] }, id }
      const [first, second] = await Promise.all([store.record(message), store.record({ ...message, data: { tags: ['a', 'b'], text: 'hi' } })])
      expect([first.id, second.id]).toEqual([id, id])
      expect([first.repeated, second.repeated].filter(Boolean)).toHaveLength(1)
      expect((await store.list('contact')).items).toHaveLength(1)

      const changed = await store.record({ ...message, data: { text: 'hi again' } })
      expect(changed.id).not.toBe(id)
      expect((await store.record({ ...message, formId: 'survey' })).formId).toBe('survey')
      expect((await store.get('contact', id))?.data.text).toBe('hi')
    })

    it('saves a message again that was taken for spam at first', async () => {
      const message = { formId: 'contact', data: { text: 'hi' }, id: crypto.randomUUID() }
      await store.record({ ...message, spam: true })
      expect(await store.record({ ...message, spam: true })).toMatchObject({ repeated: true })
      const results = await Promise.all([store.record(message), store.record(message)])
      expect(results.map(({ id, spam }) => [id, spam])).toEqual([[message.id, false], [message.id, false]])
      expect(results.filter(({ repeated }) => repeated)).toHaveLength(1)
      expect(await store.record(message)).toMatchObject({ repeated: true, spam: false })
      expect((await store.list('contact', { includeSpam: true })).items).toHaveLength(1)
    })

    it('forgets who sent an old message, and keeps the message', async () => {
      const meta = { ip: '203.0.113.7', userAgent: 'Browser', ref: 'https://example.com/contact' }
      const { id } = await store.record({ formId: 'contact', data: { text: 'old' }, meta })
      const recent = await store.record({ formId: 'contact', data: { text: 'new' }, meta })
      await db.update(formSubmissions).set({ createdAt: new Date(Date.now() - 31 * 86_400_000) }).where(eq(formSubmissions.id, id))
      await forgetSenders(db, { olderThanDays: 30 })
      expect(await store.get('contact', id)).toMatchObject({ data: { text: 'old' }, meta: { ref: 'https://example.com/contact' } })
      expect((await store.get('contact', id))?.meta).not.toHaveProperty('ip')
      expect((await store.get('contact', recent.id))?.meta).toEqual(meta)
      await expect(forgetSenders(db, { olderThanDays: Number.NaN })).rejects.toBeInstanceOf(RangeError)
    })

    it('delete is scoped by formId', async () => {
      const rec = await store.record({ formId: 'contact', data: { x: '1' } })
      await store.delete('other-form', rec.id) // wrong form — no-op
      expect(await store.get('contact', rec.id)).not.toBeNull()
      await store.delete('contact', rec.id)
      expect(await store.get('contact', rec.id)).toBeNull()
    })
  })

  describe('list paging', () => {
    async function pageAll(s: SubmissionStore, limit: number) {
      const ids: string[] = []
      let cursor: string | undefined
      let pages = 0
      do {
        const page = await s.list('contact', { limit, cursor })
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
      const { ids, pages } = await pageAll(store, 2)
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
      const { ids } = await pageAll(store, 2)
      const rows = await Promise.all(ids.map((id) => store.get('contact', id)))
      const times = rows.map((r) => Date.parse(r!.createdAt))
      expect(times).toEqual([...times].sort((a, b) => b - a))
      expect(new Set(ids).size).toBe(5)
    })

    it('still accepts a legacy createdAt ISO cursor', async () => {
      await store.record({ formId: 'contact', data: { n: '1' } })
      const page = await store.list('contact', { cursor: new Date(Date.now() + 60_000).toISOString() })
      expect(page.items).toHaveLength(1)
    })

    it('rejects a malformed cursor with RangeError', async () => {
      for (const cursor of ['', 'not-a-cursor', '1', 'a'.repeat(129)]) {
        await expect(store.list('contact', { cursor })).rejects.toBeInstanceOf(RangeError)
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
      const list = await store.list('contact', { includeSpam: true })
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
      const got = r.ok ? await store.get('contact', r.value.id) : null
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
      const withSpam = await store.list('contact', { includeSpam: true })
      expect(withSpam.items).toHaveLength(1)
      const cleanOnly = await store.list('contact')
      expect(cleanOnly.items).toHaveLength(0)
    })
  })
})
