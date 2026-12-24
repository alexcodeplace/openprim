import { createInTurn, isD1Client } from '@openprim/db/locking'
import { sql } from 'drizzle-orm'
import type { Actor } from '@openprim/util/actor'
import { readContext } from './entries.js'
import { buildContentQueryPredicate, type ContentDb } from './query.js'
import { readRows, type ContentSqlReader } from './rows.js'
import type { ContentMigrationAdapter } from './schema.js'
import { safeSnippet, SNIPPET_MARKERS } from './search-snippet.js'

export interface ContentSearchOptions {
  /** The language of the texts, for word forms. PostgreSQL knows these: `SELECT cfgname FROM pg_ts_config`. D1 finds words as they are written. */
  language?: string
}

/** The index for the search, one statement each, for a migration file of yours. `pushSearch` runs them for you. */
export function contentSearchSql(adapter: ContentMigrationAdapter, { language = 'english' }: ContentSearchOptions = {}): readonly string[] {
  if (adapter === 'postgres') {
    return [
      `ALTER TABLE content_entries ADD COLUMN IF NOT EXISTS search_vector tsvector GENERATED ALWAYS AS (
        setweight(to_tsvector(${quoted(language)}, coalesce(title, '')), 'A') ||
        setweight(to_tsvector(${quoted(language)}, regexp_replace(coalesce(body, ''), '<[^>]*>', ' ', 'g')), 'B')) STORED`,
      'CREATE INDEX IF NOT EXISTS content_entries_search_idx ON content_entries USING GIN (search_vector)',
    ]
  }
  const forget = "INSERT INTO content_entries_fts(content_entries_fts, rowid, title, body) VALUES ('delete', old.rowid, old.title, old.body);"
  const learn = 'INSERT INTO content_entries_fts(rowid, title, body) VALUES (new.rowid, new.title, new.body);'
  return [
    "CREATE VIRTUAL TABLE IF NOT EXISTS content_entries_fts USING fts5(title, body, content='content_entries', content_rowid='rowid')",
    `CREATE TRIGGER IF NOT EXISTS content_entries_fts_ai AFTER INSERT ON content_entries BEGIN ${learn} END`,
    `CREATE TRIGGER IF NOT EXISTS content_entries_fts_ad AFTER DELETE ON content_entries BEGIN ${forget} END`,
    `CREATE TRIGGER IF NOT EXISTS content_entries_fts_au AFTER UPDATE ON content_entries BEGIN ${forget} ${learn} END`,
    "INSERT INTO content_entries_fts(content_entries_fts) VALUES ('rebuild')",
  ]
}

const quoted = (text: string) => `'${text.replaceAll("'", "''")}'`

/** Creates the index for `createContentSearch` if it doesn't exist, after `pushSchema`. Entries that are there already are in it too. */
export async function pushSearch(db: ContentDb, options?: ContentSearchOptions): Promise<void> {
  const found = await readRows(db, isD1Client(db) ? sql`SELECT 1 AS found FROM sqlite_schema WHERE name = 'content_entries_fts_au'`
    : sql`SELECT 1 AS found FROM pg_class WHERE oid = to_regclass('content_entries_search_idx')`)
  if (found.length > 0) return
  if (isD1Client(db)) {
    // All or nothing: with only the triggers, the entries that are there already would stay out of the index.
    const [first, ...rest] = contentSearchSql('d1', options).map((statement) => db.prepare(sql.raw(statement)))
    await db.batch([first!, ...rest])
    return
  }
  const postgres: ContentSqlReader = db
  for (const statement of contentSearchSql('postgres', options)) await postgres.execute(createInTurn(statement))
}

export interface ContentSearchCtx {
  readonly db: ContentDb
  /** Who searches. `null` is a visitor. */
  readonly actor: Actor | null
}

export interface ContentSearchHit {
  entityType: string
  id: string
  rank: number
  title?: string
  /** Safe HTML with the found words in `<mark>`. */
  snippetHtml?: string
}

/** Fits `searchEntities` of `@openprim/search`, and you can call it without that package. */
export type ContentSearch = (query: string, ctx: ContentSearchCtx, window: { limit: number; offset: number }) => Promise<{ hits: ContentSearchHit[]; total: number }>

interface Found extends Record<string, unknown> { id: string; title: string; rank: number; snippet: string; total: number | string }

/** Finds entries for `searchEntities` of `@openprim/search`, on PostgreSQL and D1. It gives only what this person may read. */
export function createContentSearch({ types, language = 'english' }: ContentSearchOptions & {
  /** Only these content types. All of them when you leave it out. */
  types?: readonly string[]
} = {}): ContentSearch {
  return async (query, { db, actor }, { limit, offset }) => {
    const words = query.match(/[\p{L}\p{M}\p{N}]+/gu)
    if (!words) return { hits: [], total: 0 }
    const d1 = isD1Client(db)
    const mayRead = buildContentQueryPredicate({ search: query.slice(0, 2_000), types: types && [...types] }, await readContext(db, actor), d1 ? 'sqlite' : 'postgres')
    const rows = await readRows<Found>(db, d1 ? onD1(words) : onPostgres())

    function onPostgres() {
      const config = sql.raw(quoted(language)), wanted = sql`to_tsquery(${config}, ${query})`
      const marks = sql.raw("'StartSel=' || chr(1) || ',StopSel=' || chr(2) || ',MaxWords=30,MinWords=15,ShortWord=3'")
      return sql`SELECT id, title, ts_rank(search_vector, ${wanted}) AS rank, count(*) OVER()::int AS total,
          ts_headline(${config}, regexp_replace(body, '<[^>]*>', ' ', 'g'), ${wanted}, ${marks}) AS snippet
        FROM content_entries WHERE ${mayRead} AND search_vector @@ ${wanted}
        ORDER BY rank DESC, published_at DESC NULLS LAST, id LIMIT ${limit} OFFSET ${offset}`
    }

    function onD1(words: readonly string[]) {
      // The query is written for PostgreSQL: `oak:* & tab:*`. Here every word is a prefix too.
      const wanted = words.map((word) => `"${word}"*`).join(' ')
      const matches = sql`content_entries_fts JOIN content_entries ON content_entries.rowid = content_entries_fts.rowid WHERE content_entries_fts MATCH ${wanted} AND ${mayRead}`
      // A word in the title counts as much more as on PostgreSQL.
      return sql`SELECT content_entries.id, content_entries.title, -bm25(content_entries_fts, 2.5, 1.0) AS rank, (SELECT COUNT(*) FROM ${matches}) AS total,
          snippet(content_entries_fts, 1, ${sql.raw(SNIPPET_MARKERS.start)}, ${sql.raw(SNIPPET_MARKERS.stop)}, '...', 30) AS snippet
        FROM ${matches} ORDER BY rank DESC, content_entries.published_at DESC, content_entries.id LIMIT ${limit} OFFSET ${offset}`
    }

    return {
      hits: rows.map(({ id, title, rank, snippet }) => ({ entityType: 'content', id, rank, title, snippetHtml: safeSnippet(snippet, { start: '<mark>', stop: '</mark>' }) })),
      total: Number(rows[0]?.total ?? 0),
    }
  }
}
