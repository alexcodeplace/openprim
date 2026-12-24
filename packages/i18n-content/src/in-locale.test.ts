import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { TransactionalDatabase } from '@openprim/db'
import { bothDatabases } from './d1-harness.js'
import { hashSource } from './hash.js'
import { inLocale, listInLocale, sourceChanged, visitorLocale } from './in-locale.js'
import { upsertLanguage } from './languages.js'
import { pushSchema } from './migrate.js'
import { languages, translationValue, type I18nContentSchema } from './schema.js'
import { getTranslations } from './query.js'
import { markFailed, removeTranslations, setTranslation } from './store.js'

describe.each(await bothDatabases())('a record in a language on %s', (_name, h) => {
  const db = h.db as unknown as TransactionalDatabase<I18nContentSchema>
  const post = { entityType: 'post', entityId: 'p1' }
  const original = { title: 'Oak table', body: 'Solid wood.' }
  const translate = async (field: 'title' | 'body', value: string, entityId = 'p1', source = original[field]) =>
    setTranslation(db, { entityType: 'post', entityId, fieldKey: field, locale: 'de', value, sourceHash: await hashSource(source) })

  beforeAll(() => pushSchema(h.db))
  beforeEach(async () => {
    await db.delete(translationValue)
    await db.delete(languages)
    await upsertLanguage(db, { code: 'en', isActive: true, isDefault: true })
    await upsertLanguage(db, { code: 'de', isActive: true })
    await upsertLanguage(db, { code: 'fr', isActive: false })
  })
  afterAll(() => h.teardown())

  it('shows the translation when it is there', async () => {
    await translate('title', 'Eichentisch')
    await translate('body', 'Massivholz.')
    expect(await inLocale(db, post, 'de', original)).toEqual({ values: { title: 'Eichentisch', body: 'Massivholz.' }, original: {}, translated: true })
  })

  it('shows the original where a translation is missing, failed or outdated, and says why', async () => {
    await translate('title', 'Eichentisch')
    expect(await inLocale(db, post, 'de', original)).toEqual({ values: { title: 'Eichentisch', body: 'Solid wood.' }, original: { body: 'missing' }, translated: false })

    await markFailed(db, { ...post, fieldKey: 'body', locale: 'de' })
    expect((await inLocale(db, post, 'de', original)).original).toEqual({ body: 'missing' })

    await sourceChanged(db, post, { title: 'Oak dining table', body: original.body })
    expect(await inLocale(db, post, 'de', { ...original, title: 'Oak dining table' }))
      .toEqual({ values: { title: 'Oak dining table', body: 'Solid wood.' }, original: { title: 'outdated', body: 'missing' }, translated: false })
  })

  it('keeps an older translation when a new one fails, and counts an empty one as missing', async () => {
    await translate('title', 'Eichentisch')
    const changed = { title: 'Oak dining table' }
    await sourceChanged(db, post, changed)
    await markFailed(db, { ...post, fieldKey: 'title', locale: 'de' })
    expect(await inLocale(db, post, 'de', changed)).toEqual({ values: changed, original: { title: 'outdated' }, translated: false })
    expect(await getTranslations(db, { ...post, locale: 'de' })).toEqual({ title: 'Eichentisch' })

    await db.update(translationValue).set({ value: '' }) // as an older version left it
    expect(await inLocale(db, post, 'de', changed)).toEqual({ values: changed, original: { title: 'missing' }, translated: false })
    expect(await getTranslations(db, { ...post, locale: 'de' })).toEqual({})
  })

  it('keeps a translation when the original did not really change', async () => {
    await translate('title', 'Eichentisch')
    await sourceChanged(db, post, { title: '  Oak table ' })
    expect((await inLocale(db, post, 'de', { title: original.title })).values).toEqual({ title: 'Eichentisch' })
  })

  it('does not show a translation that was finished after the original changed', async () => {
    const changed = { title: 'Oak dining table' }
    await sourceChanged(db, post, changed)
    await translate('title', 'Eichentisch') // made from the text before
    expect(await inLocale(db, post, 'de', changed)).toEqual({ values: changed, original: { title: 'outdated' }, translated: false })

    await setTranslation(db, { ...post, fieldKey: 'title', locale: 'de', value: 'Esstisch', sourceHash: await hashSource(original.title), manualOverride: true })
    expect((await inLocale(db, post, 'de', changed)).values).toEqual({ title: 'Esstisch' })
  })

  it('shows the original as it is in its own language, and for an empty text', async () => {
    const shown = { values: original, original: {}, translated: true }
    expect(await inLocale(db, post, 'en', original)).toEqual(shown)
    expect(await inLocale(db, post, 'de', original, { sourceLocale: 'de' })).toEqual(shown)
    expect(await inLocale(db, post, 'de', { title: '' })).toEqual({ values: { title: '' }, original: {}, translated: true })
  })

  it('reads a list at once', async () => {
    await translate('title', 'Stuhl', 'p2', 'Chair')
    const list = await listInLocale(db, 'post', 'de', new Map([['p1', { title: 'Oak table' }], ['p2', { title: 'Chair' }]]))
    expect([...list]).toEqual([
      ['p1', { values: { title: 'Oak table' }, original: { title: 'missing' }, translated: false }],
      ['p2', { values: { title: 'Stuhl' }, original: {}, translated: true }],
    ])
    expect(await listInLocale(db, 'post', 'de', new Map())).toEqual(new Map())
  })

  it('forgets a record that is deleted', async () => {
    await translate('title', 'Eichentisch')
    await translate('title', 'Stuhl', 'p2', 'Chair')
    await removeTranslations(db, post)
    expect((await inLocale(db, post, 'de', original)).original).toEqual({ title: 'missing', body: 'missing' })
    expect((await inLocale(db, { ...post, entityId: 'p2' }, 'de', { title: 'Chair' })).values).toEqual({ title: 'Stuhl' })
  })

  it('finds the language of a visitor among the active ones', async () => {
    const from = (path: string, headers: Record<string, string> = {}) => visitorLocale(db, new Request(`https://example.com${path}`, { headers }))
    expect(await from('/de/post')).toBe('de')
    expect(await from('/post', { 'accept-language': 'fr, de;q=0.8' })).toBe('de')
    expect(await from('/fr/post')).toBe('en')
    await db.delete(languages)
    await expect(from('/')).rejects.toMatchObject({ code: 'NO_DEFAULT_LOCALE' })
  })
})
