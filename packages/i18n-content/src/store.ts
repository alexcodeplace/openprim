import { and, eq, ne, not, sql } from 'drizzle-orm'
import { on, type I18nContentDb } from './db.js'
import { UnknownLocaleError } from './errors.js'
import { isLocaleActive } from './languages.js'
import type { MarkFailedArgs, MarkStaleArgs, SetTranslationArgs } from './model.js'
import { oneOf } from './query.js'
import { translationValue } from './schema.js'
import { assertEntityId, assertEntityType, assertFieldKey } from './validate.js'

export async function setTranslation(
  q: I18nContentDb,
  args: SetTranslationArgs,
): Promise<void> {
  assertEntityType(args.entityType)
  assertFieldKey(args.fieldKey)
  assertEntityId(args.entityId)

  // KNOWN: non-transactional check before upsert — locale-deactivation race is an admin-time event; FK on locale prevents truly invalid codes; accepted.
  if (!(await isLocaleActive(q, args.locale))) {
    throw new UnknownLocaleError(args.locale)
  }

  const manualOverride = args.manualOverride ?? false
  const sourceHash = args.sourceHash ?? ''
  const modelId = args.modelId ?? null
  const isProtectedMachineWrite = !manualOverride
  const now = new Date()

  const conflictTarget = [
    translationValue.entityType,
    translationValue.entityId,
    translationValue.fieldKey,
    translationValue.locale,
  ]

  if (isProtectedMachineWrite) {
    await on(q)
      .insert(translationValue)
      .values({
        entityType: args.entityType,
        entityId: args.entityId,
        fieldKey: args.fieldKey,
        locale: args.locale,
        value: args.value,
        sourceHash,
        modelId,
        manualOverride: false,
        status: 'OK',
        translatedAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: conflictTarget,
        set: {
          value: sql`excluded.value`,
          sourceHash: sql`excluded.source_hash`,
          modelId: sql`excluded.model_id`,
          status: sql`'OK'`,
          translatedAt: now,
          updatedAt: now,
        },
        setWhere: sql`NOT ${translationValue.manualOverride}`,
      })
    return
  }

  await on(q)
    .insert(translationValue)
    .values({
      entityType: args.entityType,
      entityId: args.entityId,
      fieldKey: args.fieldKey,
      locale: args.locale,
      value: args.value,
      sourceHash,
      modelId,
      manualOverride,
      status: 'OK',
      translatedAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: conflictTarget,
      set: {
        value: args.value,
        sourceHash,
        modelId,
        manualOverride,
        status: 'OK',
        translatedAt: now,
        updatedAt: now,
      },
    })
}

/** A text that is there already stays, and counts as outdated. */
export async function markFailed(
  q: I18nContentDb,
  args: MarkFailedArgs,
): Promise<void> {
  assertEntityType(args.entityType)
  assertFieldKey(args.fieldKey)
  assertEntityId(args.entityId)

  // KNOWN: non-transactional check before upsert — locale-deactivation race is an admin-time event; FK on locale prevents truly invalid codes; accepted.
  if (!(await isLocaleActive(q, args.locale))) {
    throw new UnknownLocaleError(args.locale)
  }

  const sourceHash = args.sourceHash ?? ''
  const modelId = args.modelId ?? null
  const now = new Date()

  const conflictTarget = [
    translationValue.entityType,
    translationValue.entityId,
    translationValue.fieldKey,
    translationValue.locale,
  ]

  await on(q)
    .insert(translationValue)
    .values({
      entityType: args.entityType,
      entityId: args.entityId,
      fieldKey: args.fieldKey,
      locale: args.locale,
      value: '',
      sourceHash,
      modelId,
      manualOverride: false,
      status: 'FAILED',
      translatedAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: conflictTarget,
      set: {
        status: sql`'FAILED'`,
        // Since when it fails. Only the first failure sets it.
        translatedAt: sql`CASE WHEN ${translationValue.status} = 'FAILED' THEN coalesce(${translationValue.translatedAt}, excluded.translated_at) ELSE excluded.translated_at END`,
        updatedAt: now,
      },
      // MUST NOT downgrade an existing OK row: a transient error must
      // not destroy published content. Only rows that are missing, STALE, or
      // already FAILED may be written — an OK row is preserved as-is.
      setWhere: sql`NOT ${translationValue.manualOverride} AND ${translationValue.status} <> 'OK'`,
    })
}

/** Deletes all translations of a record, for example because the record itself is deleted. It does not know who asks, so check that first. */
export async function removeTranslations(q: I18nContentDb, { entityType, entityId }: { entityType: string; entityId: string }): Promise<void> {
  assertEntityType(entityType)
  assertEntityId(entityId)
  await on(q).delete(translationValue).where(and(eq(translationValue.entityType, entityType), eq(translationValue.entityId, entityId)))
}

export async function markStale(
  q: I18nContentDb,
  args: MarkStaleArgs,
): Promise<void> {
  assertEntityType(args.entityType)
  assertEntityId(args.entityId)

  const entries = Object.entries(args.fieldHashes)
  if (entries.length === 0) {
    return
  }
  for (const [field] of entries) assertFieldKey(field)

  // One statement for all fields, because D1 allows fifty per request. A field key has no colon, so each pair is unambiguous.
  const current = entries.map(([field, hash]) => `${field}:${hash}`)
  await on(q)
    .update(translationValue)
    .set({ status: 'STALE', updatedAt: new Date() })
    .where(
      and(
        eq(translationValue.entityType, args.entityType),
        eq(translationValue.entityId, args.entityId),
        eq(translationValue.manualOverride, false),
        ne(translationValue.status, sql`'FAILED'`),
        oneOf(translationValue.fieldKey, Object.keys(args.fieldHashes)),
        not(oneOf(sql`(${translationValue.fieldKey} || ':' || ${translationValue.sourceHash})`, current)),
      ),
    )
}
