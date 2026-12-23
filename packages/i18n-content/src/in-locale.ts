import { and, eq } from 'drizzle-orm'
import { resolveLocale, type ResolveLocaleOptions } from '@openprim/i18n'
import { on, type I18nContentDb } from './db.js'
import { I18nContentError } from './errors.js'
import { hashSource } from './hash.js'
import { listLanguages } from './languages.js'
import { oneOf } from './query.js'
import { languages, translationValue } from './schema.js'
import { markStale } from './store.js'
import { assertEntityType, assertFieldKey } from './validate.js'

export interface EntityRef {
  entityType: string
  entityId: string
}

export interface InLocale<Field extends string = string> {
  /** The text to show for each field: the translation, or the original when there is none that is up to date. */
  values: Record<Field, string>
  /** The fields that show the original, and why. */
  original: Partial<Record<Field, 'missing' | 'outdated'>>
  /** True when no field shows the original. */
  translated: boolean
}

export interface InLocaleOptions {
  /** The language of the original texts. The default language when you leave it out. */
  sourceLocale?: string
}

type Texts<Field extends string> = Readonly<Record<Field, string>>

/** The texts of one record in a language. Give it the original texts, by field. */
export async function inLocale<Field extends string>(
  db: I18nContentDb,
  { entityType, entityId }: EntityRef,
  locale: string,
  original: Texts<Field>,
  options: InLocaleOptions = {},
): Promise<InLocale<Field>> {
  const records = await listInLocale(db, entityType, locale, new Map([[entityId, original]]), options)
  return records.get(entityId)!
}

/** `inLocale` for the records of a list, with one read for all of them. The keys of `originals` are the ids of the records. */
export async function listInLocale<Field extends string>(
  db: I18nContentDb,
  entityType: string,
  locale: string,
  originals: ReadonlyMap<string, Texts<Field>>,
  options: InLocaleOptions = {},
): Promise<Map<string, InLocale<Field>>> {
  assertEntityType(entityType)
  const fields = [...new Set([...originals.values()].flatMap((texts) => Object.keys(texts)))]
  for (const field of fields) assertFieldKey(field)
  if (fields.length === 0 || locale === (options.sourceLocale ?? await defaultLanguage(db))) {
    return new Map([...originals].map(([id, texts]) => [id, { values: { ...texts }, original: {}, translated: true }]))
  }

  const rows = await on(db)
    .select({ entityId: translationValue.entityId, field: translationValue.fieldKey, value: translationValue.value, status: translationValue.status,
      sourceHash: translationValue.sourceHash, manualOverride: translationValue.manualOverride })
    .from(translationValue)
    .where(and(
      eq(translationValue.entityType, entityType),
      eq(translationValue.locale, locale),
      oneOf(translationValue.entityId, [...originals.keys()]),
      oneOf(translationValue.fieldKey, fields),
    ))
  const stored = new Map(rows.map((row) => [`${row.field} ${row.entityId}`, row]))

  return new Map(await Promise.all([...originals].map(async ([id, texts]) => {
    const values: Record<string, string> = { ...texts }
    const original: Record<string, 'missing' | 'outdated'> = {}
    for (const field of Object.keys(texts)) {
      if (values[field] === '') continue // nothing to translate
      const row = stored.get(`${field} ${id}`)
      if (!row?.value || row.status === 'FAILED') original[field] = 'missing'
      else if (row.status === 'STALE' || await isFromAnotherText(row, texts[field as Field])) original[field] = 'outdated'
      else values[field] = row.value
    }
    return [id, { values, original, translated: Object.keys(original).length === 0 } as InLocale<Field>] as const
  })))
}

/** A translation can be finished after the original changed. What somebody wrote by hand counts for every text. */
async function isFromAnotherText({ sourceHash, manualOverride }: { sourceHash: string; manualOverride: boolean }, text: string): Promise<boolean> {
  return !manualOverride && sourceHash !== '' && sourceHash !== await hashSource(text)
}

async function defaultLanguage(db: I18nContentDb): Promise<string | undefined> {
  const [row] = await on(db).select({ code: languages.code }).from(languages).where(eq(languages.isDefault, true)).limit(1)
  return row?.code
}

/** Call it after the original texts of a record changed. Translations made from another text are outdated from then on. */
export async function sourceChanged(db: I18nContentDb, ref: EntityRef, original: Texts<string>): Promise<void> {
  const hashes = await Promise.all(Object.entries(original).map(async ([field, text]) => [field, await hashSource(text)] as const))
  await markStale(db, { entityType: ref.entityType, entityId: ref.entityId, fieldHashes: Object.fromEntries(hashes) })
}

/** The active language that fits a request: from its address, its cookie or the browser, and else the default language. */
export async function visitorLocale(db: I18nContentDb, request: Request, options?: ResolveLocaleOptions): Promise<string> {
  const active = await listLanguages(db, { activeOnly: true })
  const defaultLocale = active.find((language) => language.isDefault)?.code ?? await defaultLanguage(db)
  if (defaultLocale === undefined) throw new I18nContentError('NO_DEFAULT_LOCALE', 'no default locale configured')
  return resolveLocale({ locales: active.map(({ code }) => code), defaultLocale, messages: {} }, request, options)
}
