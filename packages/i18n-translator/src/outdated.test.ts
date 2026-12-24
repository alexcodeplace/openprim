import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { TransientError, type AIRequest } from '@openprim/ai'
import { extractMessageText, makeMockAdapter } from '@openprim/ai/mock'
import { makeOpenAiCompatAdapter } from '@openprim/ai/openai-compat'
import type { TransactionalDatabase } from '@openprim/db'
import { createD1Client } from '@openprim/db/sqlite/d1'
import { NoAdaptersConfiguredError } from './errors.js'
import { i18nContentSchema, markFailed, pushSchema, setTranslation, sourceChanged, upsertLanguage, type I18nContentSchema } from '@openprim/i18n-content'
import { startD1 } from '@tooling/vitest-config/d1'
import { translateOutdated } from './outdated.js'
import { makePgHarness } from './pg-harness.js'

async function makeD1() {
  const { binding, stop } = await startD1()
  return { db: createD1Client(binding, { schema: i18nContentSchema }), teardown: stop }
}

describe.each([['PostgreSQL', await makePgHarness()], ['D1', await makeD1()]] as const)('translateOutdated on %s', (_name, h) => {
  // The test reads the rows itself, with the types of PostgreSQL.
  const db = h.db as unknown as TransactionalDatabase<I18nContentSchema>
  let asked: string[] = []
  let originals: Record<string, string> = {}
  let meanwhile = () => {}
  const adapter = { ...makeMockAdapter(), call: async (req: AIRequest) => {
    const text = extractMessageText(req.messages)
    asked.push(text)
    meanwhile()
    if (text.includes('a page')) return { content: '<html><style>p { color: red }</style><p>Bad gateway</p></html>', model: req.model, provider: 'mock', usage: { promptTokens: 1, completionTokens: 1 } }
    if (text.includes('refuse')) throw new Error('no')
    const fields = [...text.matchAll(/^- (\w+): (.*)$/gm)].map((match) => [match[1]!, `[fr] ${match[2]}`])
    return { content: JSON.stringify(Object.fromEntries(fields)), model: req.model, provider: 'mock', usage: { promptTokens: 1, completionTokens: 1 } }
  } }
  const options = {
    source: { getSourceText: async ({ entityId }: { entityId: string }) => {
      const title = originals[entityId]
      if (title === undefined) throw new Error('gone')
      // An empty column of a database is null, whatever the types say.
      return { locale: 'en', fields: { title: title === 'null' ? null : title } as Record<string, string> }
    } },
    fallbackChain: [{ adapter, model: 'm' }],
  }
  const translated = async (entityId: string, more: object = {}) => {
    const record = { entityType: 'deal', entityId }
    await setTranslation(db, { ...record, fieldKey: 'title', locale: 'fr', value: 'before', sourceHash: 'old', ...more })
    await sourceChanged(db, record, { title: originals[entityId] ?? 'gone' })
  }
  const rows = async () => {
    const list = await db.execute<{ id: string; value: string; status: string }>(sql`SELECT entity_id AS id, value, status FROM translation_value ORDER BY entity_id`) as unknown
    return (Array.isArray(list) ? list : (list as { rows: unknown[] }).rows).map((row) => Object.values(row as object).join(' '))
  }

  beforeAll(async () => {
    await pushSchema(db)
    await upsertLanguage(db, { code: 'en', isActive: true, isDefault: true })
    await upsertLanguage(db, { code: 'fr', isActive: true })
  })
  beforeEach(async () => {
    asked = []
    originals = {}
    meanwhile = () => {}
    await db.execute(sql`DELETE FROM translation_value`)
  })
  afterAll(() => h.teardown())

  it('translates what is out of date, once', async () => {
    originals = { a: 'New a', b: 'New b', manual: 'New manual' }
    await translated('a')
    await translated('b')
    await translated('manual', { manualOverride: true })
    expect(await translateOutdated(db, options)).toEqual({ translated: 2, failed: 0 })
    expect(await rows()).toEqual(['a [fr] New a OK', 'b [fr] New b OK', 'manual before OK'])
    expect(await translateOutdated(db, options)).toEqual({ translated: 0, failed: 0 })
    expect(asked).toHaveLength(2)
  })

  it('goes on after a record that has no original any more', async () => {
    originals = { b: 'New b' }
    await translated('a')
    await translated('b')
    expect(await translateOutdated(db, { ...options, limit: 1 })).toEqual({ translated: 0, failed: 1 })
    expect(await translateOutdated(db, { ...options, limit: 1 })).toEqual({ translated: 1, failed: 0 })
    expect(await rows()).toEqual(['a before STALE', 'b [fr] New b OK'])
  })

  it('keeps the older text when it fails, and tries again with growing gaps', async () => {
    originals = { a: 'refuse' }
    await translated('a')
    expect(await translateOutdated(db, options)).toEqual({ translated: 0, failed: 1 })
    expect(await rows()).toEqual(['a before FAILED'])
    expect(await translateOutdated(db, options)).toEqual({ translated: 0, failed: 0 })

    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
    /** Tries when it was tried `last` minutes ago, and has been failing for `since` minutes. */
    const tries = async (last: number, since: number | null) => {
      await db.execute(sql`UPDATE translation_value SET status = 'FAILED', updated_at = ${ago(last)}, translated_at = ${since === null ? null : ago(since)}`)
      return (await translateOutdated(db, options)).failed === 1
    }
    expect([await tries(4, 4), await tries(6, 6)]).toEqual([false, true])
    expect([await tries(25, 60), await tries(35, 60)]).toEqual([false, true])
    expect([await tries(23 * 60, 9_000), await tries(25 * 60, 9_000)]).toEqual([false, true])
    expect(await tries(6, null)).toBe(true) // from an older version

    originals = { a: 'Better' }
    await db.execute(sql`UPDATE translation_value SET updated_at = ${ago(6)}, translated_at = ${ago(6)}`)
    expect(await translateOutdated(db, options)).toEqual({ translated: 1, failed: 0 })
    expect(await rows()).toEqual(['a [fr] Better OK'])
  })

  it('stops at the first record when the providers are down', async () => {
    originals = { a: 'New a', b: 'New b', c: 'New c' }
    for (const id of ['a', 'b', 'c']) await translated(id)
    meanwhile = () => { throw new TransientError('down', 'mock') }
    expect(await translateOutdated(db, options)).toEqual({ translated: 0, failed: 1 })
    expect(asked).toHaveLength(1)
    const now = await rows()
    expect(now.filter((row) => row.endsWith('before STALE'))).toHaveLength(2)
    expect(now.filter((row) => row.endsWith('before FAILED'))).toHaveLength(1)
  })

  it('stops at the first record when a provider can not be reached', async () => {
    originals = { a: 'New a', b: 'New b' }
    await translated('a')
    await translated('b')
    let requests = 0
    const unreachable = makeOpenAiCompatAdapter({ apiKey: 'synthetic-key', fetch: async () => { requests++; throw new TypeError('fetch failed') } })
    expect(await translateOutdated(db, { ...options, fallbackChain: [{ adapter: unreachable, model: 'x' }] })).toEqual({ translated: 0, failed: 1 })
    expect(requests).toBe(1)
    expect(await translateOutdated(db, { ...options, fallbackChain: [{ adapter: unreachable, model: 'x' }, ...options.fallbackChain] })).toEqual({ translated: 1, failed: 0 })
  })

  it('goes on when only one of two providers is down', async () => {
    originals = { a: 'New a', b: 'New b' }
    await translated('a')
    await translated('b')
    const down = { provider: 'down', call: async () => { throw new TransientError('down', 'down') } }
    expect(await translateOutdated(db, { ...options, fallbackChain: [{ adapter: down, model: 'x' }, ...options.fallbackChain] })).toEqual({ translated: 2, failed: 0 })
  })

  it('stops when three records in a row fail', async () => {
    originals = Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((id) => [id, 'a page']))
    for (const id of Object.keys(originals)) await translated(id)
    expect(await translateOutdated(db, options)).toEqual({ translated: 0, failed: 3 })
    expect((await rows()).filter((row) => row.endsWith('before STALE'))).toHaveLength(2)
  })

  it('finds an original again that changed while the model worked', async () => {
    originals = { a: 'New a' }
    await translated('a')
    meanwhile = () => { originals = { a: 'Newer a' } }
    expect(await translateOutdated(db, options)).toEqual({ translated: 1, failed: 0 })
    expect(await rows()).toEqual(['a [fr] New a STALE'])
    expect(await translateOutdated(db, options)).toEqual({ translated: 1, failed: 0 })
    expect(await rows()).toEqual(['a [fr] Newer a OK'])
  })

  it('leaves the other languages alone when the original did not change', async () => {
    originals = { a: 'New a' }
    await upsertLanguage(db, { code: 'de', isActive: true })
    await setTranslation(db, { entityType: 'deal', entityId: 'a', fieldKey: 'title', locale: 'de', value: 'Neues a' })
    await markFailed(db, { entityType: 'deal', entityId: 'a', fieldKey: 'title', locale: 'fr' })
    await db.execute(sql`UPDATE translation_value SET updated_at = ${new Date(Date.now() - 90_000_000).toISOString()}`)
    expect(await translateOutdated(db, options)).toEqual({ translated: 1, failed: 0 })
    expect((await rows()).sort()).toEqual(['a Neues a OK', 'a [fr] New a OK'])
  })

  it('goes on after a record without a text', async () => {
    originals = { a: 'null', b: 'New b' }
    await translated('a')
    await translated('b')
    expect(await translateOutdated(db, options)).toEqual({ translated: 1, failed: 0 })
    expect(await rows()).toEqual(['a before STALE', 'b [fr] New b OK'])
  })

  it('goes on after an answer that is a web page', async () => {
    originals = { a: 'a page', b: 'New b' }
    await translated('a')
    await translated('b')
    expect(await translateOutdated(db, options)).toEqual({ translated: 1, failed: 1 })
    expect(await rows()).toEqual(['a before FAILED', 'b [fr] New b OK'])
  })

  it('says so when it can not work at all', async () => {
    originals = { a: 'New a' }
    await translated('a')
    await expect(translateOutdated(db, { ...options, fallbackChain: [] })).rejects.toBeInstanceOf(NoAdaptersConfiguredError)
    expect(await rows()).toEqual(['a before STALE'])
  })

  it('leaves a language alone that is switched off', async () => {
    originals = { a: 'New a' }
    await translated('a')
    await upsertLanguage(db, { code: 'fr', isActive: false })
    expect(await translateOutdated(db, options)).toEqual({ translated: 0, failed: 0 })
    await upsertLanguage(db, { code: 'fr', isActive: true })
  })
})
