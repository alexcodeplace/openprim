import { and, asc, eq, ne } from 'drizzle-orm'
import type { Querier, TransactionalDatabase } from '@openprim/db'
import { isD1Client, supportsPostgresTransactions } from '@openprim/db/locking'
import type { D1Client } from '@openprim/db/sqlite/d1'
import { on, type I18nContentDb } from './db.js'
import { I18nContentError } from './errors.js'
import type { Language, LocaleDirection, NewLanguage } from './model.js'
import { languages, type I18nContentSchema } from './schema.js'

function rowToLanguage(row: typeof languages.$inferSelect): Language {
  return {
    code: row.code,
    nameNative: row.nameNative,
    nameEnglish: row.nameEnglish,
    direction: row.direction as LocaleDirection | null,
    searchConfig: row.searchConfig,
    isActive: Boolean(row.isActive), // D1 stores 0 and 1
    isDefault: Boolean(row.isDefault),
    sortOrder: row.sortOrder,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export async function listLanguages(
  q: I18nContentDb,
  opts?: { activeOnly?: boolean },
): Promise<Language[]> {
  const rows = opts?.activeOnly
    ? await on(q).select().from(languages).where(eq(languages.isActive, true)).orderBy(asc(languages.sortOrder))
    : await on(q).select().from(languages).orderBy(asc(languages.sortOrder))
  return rows.map(rowToLanguage)
}

export async function getDefaultLocale(q: I18nContentDb): Promise<string> {
  const [row] = await on(q)
    .select({ code: languages.code })
    .from(languages)
    .where(eq(languages.isDefault, true))
    .limit(1)
  if (!row) {
    throw new I18nContentError('NO_DEFAULT_LOCALE', 'no default locale configured')
  }
  return row.code
}

export async function isLocaleActive(q: I18nContentDb, code: string): Promise<boolean> {
  const [row] = await on(q)
    .select({ isActive: languages.isActive })
    .from(languages)
    .where(eq(languages.code, code))
    .limit(1)
  return Boolean(row?.isActive)
}

export async function upsertLanguage(
  q: TransactionalDatabase<I18nContentSchema> | D1Client<I18nContentSchema>,
  lang: NewLanguage,
): Promise<void> {
  const now = new Date()

  const clearOtherDefault = (db: Querier<I18nContentSchema>) =>
    db
      .update(languages)
      .set({ isDefault: false, updatedAt: now })
      .where(and(eq(languages.isDefault, true), ne(languages.code, lang.code)))

  const upsertRow = (db: Querier<I18nContentSchema>) =>
    db
      .insert(languages)
      .values({
        code: lang.code,
        nameNative: lang.nameNative ?? null,
        nameEnglish: lang.nameEnglish ?? null,
        direction: lang.direction ?? null,
        searchConfig: lang.searchConfig ?? null,
        isActive: lang.isActive,
        isDefault: lang.isDefault ?? false,
        sortOrder: lang.sortOrder ?? 0,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: languages.code,
        set: {
          nameNative: lang.nameNative ?? null,
          nameEnglish: lang.nameEnglish ?? null,
          direction: lang.direction ?? null,
          searchConfig: lang.searchConfig ?? null,
          isActive: lang.isActive,
          sortOrder: lang.sortOrder ?? 0,
          updatedAt: now,
          ...(lang.isDefault !== undefined ? { isDefault: lang.isDefault } : {}),
        },
      })

  if (lang.isDefault !== true) {
    await upsertRow(on(q))
  } else if (isD1Client(q)) {
    await q.batch([q.prepare(clearOtherDefault(on(q))), q.prepare(upsertRow(on(q)))])
  } else {
    if (!supportsPostgresTransactions(on(q))) throw new TypeError('this database client has no transactions. For Neon, use neon(url, schema) from @openprim/db/neon. For another Drizzle client that has them, use fromDrizzle(client) from @openprim/db')
    await q.transaction(async (tx) => {
      await clearOtherDefault(tx)
      await upsertRow(tx)
    })
  }
}
