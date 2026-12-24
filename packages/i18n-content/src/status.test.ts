import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { TransactionalDatabase } from '@openprim/db'
import { bothDatabases } from './d1-harness.js'
import { upsertLanguage } from './languages.js'
import { pushSchema } from './migrate.js'
import type { I18nContentSchema } from './schema.js'
import { getEntityTranslationStatus, getEntityTranslationStatusFor } from './status.js'
import { markFailed, markStale, setTranslation } from './store.js'

describe.each(await bothDatabases())('how far a translation is, on %s', (_name, h) => {
  const db = h.db as unknown as TransactionalDatabase<I18nContentSchema>
  const save = (entityId: string, fieldKey: string, value = 'Text') => setTranslation(db, { entityType: 'deal', entityId, fieldKey, locale: 'fr', value, sourceHash: 'h1' })
  const status = (entityId: string) => getEntityTranslationStatus(db, { entityType: 'deal', entityId, locale: 'fr', fields: ['title', 'body'] })

  beforeAll(async () => {
    await pushSchema(h.db)
    await upsertLanguage(db, { code: 'en', isActive: true, isDefault: true })
    await upsertLanguage(db, { code: 'fr', isActive: true })
  })
  afterAll(() => h.teardown())

  it('says what is missing, failed, out of date or complete', async () => {
    expect(await status('new')).toBe('missing')
    await save('half', 'title')
    expect(await status('half')).toBe('partial')
    for (const id of ['full', 'old', 'empty']) for (const field of ['title', 'body']) await save(id, field)
    expect(await status('full')).toBe('complete')
    await markStale(db, { entityType: 'deal', entityId: 'old', fieldHashes: { title: 'changed' } })
    expect(await status('old')).toBe('stale')
    await db.execute(sql`UPDATE translation_value SET value = '' WHERE entity_id = 'empty' AND field_key = 'body'`)
    expect(await status('empty')).toBe('failed')
    await markFailed(db, { entityType: 'deal', entityId: 'broken', fieldKey: 'title', locale: 'fr' })
    expect(await status('broken')).toBe('failed')
  })

  it('answers for a whole list', async () => {
    const args = { entityType: 'deal', locale: 'fr', fields: ['title', 'body'] }
    expect([...await getEntityTranslationStatusFor(db, { ...args, entityIds: ['full', 'new', 'half'] })]).toEqual([['full', 'complete'], ['new', 'missing'], ['half', 'partial']])
    expect((await getEntityTranslationStatusFor(db, { ...args, entityIds: [] })).size).toBe(0)
    expect((await getEntityTranslationStatusFor(db, { ...args, fields: [], entityIds: ['new'] })).get('new')).toBe('complete')
    // More than D1 takes as single values.
    expect((await getEntityTranslationStatusFor(db, { ...args, entityIds: Array.from({ length: 150 }, (_, i) => `none-${i}`) })).size).toBe(150)
  })
})
