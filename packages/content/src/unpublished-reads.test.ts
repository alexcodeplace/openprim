import { sql, type SQL } from 'drizzle-orm'
import { Miniflare } from 'miniflare'
import { afterEach, describe, expect, it } from 'vitest'
import { createD1Client } from '@openprim/db/sqlite/d1'
import { createPgliteClient } from '../../db/src/postgres/pglite.js'
import { authorizeContentAction, type ContentPrincipal } from './authz.js'
import { bookType } from './lifecycle.test-helpers.js'
import { contentModelForwardMigrationSql } from './migrations/content-model.js'
import { buildContentQueryPredicate } from './query.js'
import type { ResolvedContentType } from './registry.js'
import { contentSchema } from './schema.js'
import type { ResolvedContentStatus } from './status.js'

const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => { await Promise.all(cleanups.splice(0).map((cleanup) => cleanup())) })
const columns = 'slug TEXT NOT NULL, type TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, status TEXT NOT NULL, visibility TEXT NOT NULL, author TEXT NOT NULL'

async function postgres() {
  const db = createPgliteClient({ schema: contentSchema })
  cleanups.push(() => db.$client.close())
  await db.$client.exec(`CREATE TABLE content_entries (id uuid PRIMARY KEY, ${columns}, published_at timestamptz(3), created_at timestamptz(3) NOT NULL, updated_at timestamptz(3) NOT NULL)`)
  for (const statement of contentModelForwardMigrationSql('postgres')) await db.$client.exec(statement)
  return { dialect: 'postgres' as const, run: async (query: SQL) => (await db.execute(query)).rows }
}
async function d1() {
  const worker = new Miniflare({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'] })
  cleanups.push(() => worker.dispose())
  const db = createD1Client(await worker.getD1Database('DB'))
  await db.execute(sql.raw(`CREATE TABLE content_entries (id TEXT PRIMARY KEY, ${columns}, published_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`))
  for (const statement of contentModelForwardMigrationSql('d1')) await db.execute(sql.raw(statement))
  return { dialect: 'sqlite' as const, run: (query: SQL) => db.execute(query) }
}

const type: ResolvedContentType = { ...bookType(), statusKeys: undefined, origin: 'db', version: 1, revision: 1, canonicalHash: 'a'.repeat(64) }
const status = (key: string, published: boolean, internal = false): ResolvedContentStatus => ({
  key, label: key, published, internal, excludeFromSearch: !published, publiclyQueryable: published, showInAdminAll: true, showInAdminStatusFilter: true,
  dateLabel: 'lastModified', transitionInput: 'none', origin: 'db', version: 1, revision: 1, active: true, canonicalHash: 'b'.repeat(64),
})
const statuses = [status('published', true), status('draft', false), status('scheduled', false), status('trashed', false, true), status('archived', true, true)]
const entries = statuses.flatMap(({ key }) => ['writer', 'other'].flatMap((author) => (['public', 'members', 'private'] as const).map((visibility) =>
  ({ id: crypto.randomUUID(), slug: `${key}-${author}-${visibility}`, author, status: key, visibility }))))
const isPublic = (entry: (typeof entries)[number]) => entry.status === 'published' && entry.visibility === 'public'
const principals: [string, ContentPrincipal, (entry: (typeof entries)[number]) => boolean][] = [
  ['a reader', { id: 'reader', capabilities: new Set(['read']) }, isPublic],
  ['a member', { id: 'reader', member: true, capabilities: new Set(['read']) }, (entry) => entry.status === 'published' && entry.visibility !== 'private'],
  ['an author who may not edit', { id: 'writer', capabilities: new Set(['read']) }, isPublic],
  ['an author', { id: 'writer', capabilities: new Set(['read', 'edit_own']) }, (entry) => isPublic(entry) || (entry.author === 'writer' && entry.visibility !== 'private')],
  ['an author who may read private entries', { id: 'writer', capabilities: new Set(['read', 'edit_own', 'read_private']) },
    (entry) => entry.author === 'writer' || (entry.status === 'published' && entry.visibility !== 'members')],
  ['an editor', { id: 'editor', capabilities: new Set(['read', 'edit_others']) }, (entry) => entry.visibility !== 'private'],
  ['an editor who also writes', { id: 'writer', capabilities: new Set(['read', 'edit_others']) }, (entry) => entry.visibility !== 'private'],
]

describe.each([['Postgres', postgres], ['D1', d1]] as const)('entries that are not published, or for members, on %s', (_name, open) => {
  it('are listed only for the people who may edit them', async () => {
    const { dialect, run } = await open(), stamp = '2026-08-22T00:00:00.000Z'
    for (const entry of entries) await run(sql`INSERT INTO content_entries (id, slug, type, title, body, status, visibility, author, created_at, updated_at, last_edited_by)
      VALUES (${entry.id}, ${entry.slug}, 'book', 'Title', '', ${entry.status}, ${entry.visibility}, ${entry.author}, ${stamp}, ${stamp}, 'writer')`)
    for (const [who, principal, mayRead] of principals) {
      const predicate = buildContentQueryPredicate({}, { principal, types: [type], statuses }, dialect)
      const listed = await run(sql`SELECT slug FROM content_entries WHERE ${predicate}`) as { slug: string }[]
      expect(listed.map(({ slug }) => slug).sort(), who).toEqual(entries.filter(mayRead).map(({ slug }) => slug).sort())
    }
  }, 60_000)
})

it('a single read follows the same rule', () => {
  for (const [who, principal, mayRead] of principals) for (const entry of entries) {
    const read = () => authorizeContentAction({ principal, type, operation: 'read', entry, status: statuses.find(({ key }) => key === entry.status)! })
    if (mayRead(entry)) expect(read, `${who}: ${entry.slug}`).not.toThrow()
    else expect(read, `${who}: ${entry.slug}`).toThrow(/edit|membership|readPrivate/)
  }
})
