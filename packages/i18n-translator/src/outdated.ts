import { and, asc, eq, inArray, lt, or, sql } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import { languages, sourceChanged, translationValue, type I18nContentDb, type I18nContentSchema } from '@openprim/i18n-content'
import { NoAdaptersConfiguredError } from './errors.js'
import type { TranslateEntityArgs } from './model.js'
import { translateEntity } from './translate.js'

const DAY = 86_400_000

export interface TranslateOutdatedOptions extends Pick<TranslateEntityArgs, 'source' | 'fallbackChain'> {
  /** How many fields at most in one call. 100 when you leave it out. */
  limit?: number
}

/**
 * Translates again what is out of date, the longest waiting first. Call it from a timer. A translation that failed is tried again
 * after a day.
 */
export async function translateOutdated(db: I18nContentDb, { source, fallbackChain, limit = 100 }: TranslateOutdatedOptions): Promise<{ translated: number; failed: number }> {
  if (!fallbackChain[0]?.model) throw new NoAdaptersConfiguredError()
  const q = db as Querier<I18nContentSchema>
  const waiting = await q
    .select({ id: translationValue.id, entityType: translationValue.entityType, entityId: translationValue.entityId, fieldKey: translationValue.fieldKey, locale: translationValue.locale })
    .from(translationValue)
    .innerJoin(languages, eq(languages.code, translationValue.locale))
    .where(and(
      eq(languages.isActive, true),
      eq(translationValue.manualOverride, false),
      or(eq(translationValue.status, 'STALE'), and(eq(translationValue.status, 'FAILED'), lt(translationValue.updatedAt, new Date(Date.now() - DAY)))),
    ))
    .orderBy(asc(translationValue.updatedAt), asc(translationValue.id))
    .limit(limit)

  const records = new Map<string, typeof waiting>()
  for (const row of waiting) {
    const key = JSON.stringify([row.entityType, row.entityId, row.locale])
    records.set(key, [...(records.get(key) ?? []), row])
  }

  const count = { translated: 0, failed: 0 }
  for (const rows of records.values()) {
    const { entityType, entityId, locale } = rows[0]!
    const fields = rows.map(({ fieldKey }) => fieldKey)
    try {
      let read: Record<string, string> = {}
      const remembered: typeof source = { getSourceText: async (args) => {
        const original = await source.getSourceText(args)
        read = { ...original.fields }
        return original
      } }
      const { results } = await translateEntity(db, { entityType, entityId, fields, targetLocales: [locale], source: remembered, fallbackChain })
      const outcomes = results.flatMap((result) => result.fields.map(({ outcome }) => outcome))
      count.translated += outcomes.filter((outcome) => outcome === 'OK').length
      count.failed += outcomes.filter((outcome) => outcome === 'FAILED').length
      if (outcomes.includes('OK')) await markIfChanged(db, source, { entityType, entityId }, fields, read)
    } catch (error) {
      // The original could not be read, or the language was switched off just now. Everything else is for you to know.
      if (!['SOURCE_UNAVAILABLE', 'UNKNOWN_LOCALE'].includes(String((error as { code?: unknown } | null)?.code))) throw error
      count.failed += fields.length
    }
    // What is still waiting, for example because its original is gone, goes to the end of the line.
    const ids = rows.map(({ id }) => id)
    for (let i = 0; i < ids.length; i += 50) {
      await q.update(translationValue).set({ updatedAt: new Date() })
        .where(and(inArray(translationValue.id, ids.slice(i, i + 50)), sql`${translationValue.status} <> 'OK'`))
    }
  }
  return count
}

/** The original can change while the model works. Then the new translation is out of date already, and the next call finds it. */
async function markIfChanged(db: I18nContentDb, source: TranslateEntityArgs['source'], record: { entityType: string; entityId: string }, fields: readonly string[], read: Readonly<Record<string, string>>): Promise<void> {
  const now = await source.getSourceText({ ...record, fields }).catch(() => undefined)
  const before = new Map(Object.entries(read))
  // Only these, because `sourceChanged` also marks translations in other languages that were saved without a hash.
  const changed = Object.entries(now?.fields ?? {}).filter(([field, text]) => fields.includes(field) && typeof text === 'string' && text !== before.get(field))
  if (changed.length > 0) await sourceChanged(db, record, Object.fromEntries(changed))
}
