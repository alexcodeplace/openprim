import { and, eq } from 'drizzle-orm'
import { on, type I18nContentDb } from './db.js'
import { oneOf } from './query.js'
import { translationValue } from './schema.js'

export type EntityTranslationStatus = 'missing' | 'failed' | 'partial' | 'stale' | 'complete'

export interface GetEntityTranslationStatusArgs {
  entityType: string
  entityId: string
  locale: string
  fields: readonly string[]
}

export interface GetEntityTranslationStatusForArgs {
  entityType: string
  entityIds: readonly string[]
  locale: string
  fields: readonly string[]
}

type TranslationRow = {
  fieldKey: string
  value: string
  status: string
}

/** The fields that count most come first: what failed, then what is missing, then what is out of date. */
function computeStatus(fields: readonly string[], rows: readonly TranslationRow[]): EntityTranslationStatus {
  if (fields.length === 0) return 'complete'
  if (rows.length === 0) return 'missing'
  const byField = new Map(rows.map((row) => [row.fieldKey, row]))
  const wanted = fields.map((field) => byField.get(field))
  if (wanted.some((row) => row && (row.value === '' || !['OK', 'STALE'].includes(row.status)))) return 'failed'
  if (wanted.includes(undefined)) return 'partial'
  return wanted.some((row) => row?.status === 'STALE') ? 'stale' : 'complete'
}

/** How far the translation of one record is. It does not know who asks, so check that first. */
export async function getEntityTranslationStatus(db: I18nContentDb, { entityId, ...args }: GetEntityTranslationStatusArgs): Promise<EntityTranslationStatus> {
  return (await getEntityTranslationStatusFor(db, { ...args, entityIds: [entityId] })).get(entityId)!
}

/** The same for a list, with one read. */
export async function getEntityTranslationStatusFor(db: I18nContentDb, { entityType, entityIds, locale, fields }: GetEntityTranslationStatusForArgs): Promise<Map<string, EntityTranslationStatus>> {
  const rows = entityIds.length === 0 || fields.length === 0 ? [] : await on(db)
    .select({
      entityId: translationValue.entityId,
      fieldKey: translationValue.fieldKey,
      value: translationValue.value,
      status: translationValue.status,
    })
    .from(translationValue)
    .where(and(
      eq(translationValue.entityType, entityType),
      oneOf(translationValue.entityId, entityIds),
      eq(translationValue.locale, locale),
      oneOf(translationValue.fieldKey, fields),
    ))
  const byRecord = new Map<string, TranslationRow[]>()
  for (const row of rows) byRecord.set(row.entityId, [...(byRecord.get(row.entityId) ?? []), row])
  return new Map(entityIds.map((id) => [id, computeStatus(fields, byRecord.get(id) ?? [])]))
}
