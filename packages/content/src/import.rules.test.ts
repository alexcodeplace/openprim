import { sql, type SQLWrapper } from 'drizzle-orm'
import { Miniflare } from 'miniflare'
import { afterEach, describe, expect, it } from 'vitest'
import { d1 as openprimD1 } from '@openprim/db/d1'
import { pglite } from '../../db/src/postgres/pglite.js'
import { exportContent } from './export.js'
import {
  createDbContentImportJournal,
  planContentImport,
  planPublishedContentImportReverse,
  planPublishedContentImportReverseD1,
  preparePublishContentImportD1,
  prepareResumeContentImportD1,
  prepareReversePublishedContentImportD1,
  prepareStartContentImportD1,
  previewContentImportD1,
  publishContentImport,
  resumeContentImport,
  reversePublishedContentImport,
  startContentImport,
  parseContentImport,
  type ContentExportBundle,
  type ContentImportAuthorization,
  type ContentImportCommand,
  type ContentImportConflictPolicy,
  type ContentImportDependencies,
  type ContentImportPlan,
  type ContentImportSession,
  type ContentPublishedReversePlan,
} from './import.js'
import { admin, bookType } from './lifecycle.test-helpers.js'
import { canonicalContentMigrationHash } from './canonical-hash.js'
import { normalizeContentTypeDefinition } from './registry.js'
import { contentSchema } from './schema.js'
import { normalizeContentStatusDefinition } from './status.js'
import { pushSchema } from './tables.js'

const fixed = '2026-08-22T00:00:00.000Z'
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const limits = { maxBytes: 2_000_000, maxDefinitions: 100, maxEntries: 100, maxRevisions: 100, batchSize: 10 }
const exporter = { ...admin, capabilities: [...admin.capabilities, 'content.export'] }
const exported = async (db: unknown, type: string) =>
  parseContentImport(new TextEncoder().encode(JSON.stringify(await exportContent(db as never, exporter, { types: [type], revisions: true }))), limits)
const allow: ContentImportAuthorization = { assert: async () => ({ policyVersion: 'policy-1' }) }
const clean: ContentImportDependencies = { sanitize: (html) => html.replace(/<script>.*?<\/script>/g, '') }
const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => { await Promise.all(cleanups.splice(0).map((cleanup) => cleanup())) })

interface Request { types: readonly string[]; policy?: ContentImportConflictPolicy; authorization?: ContentImportAuthorization }
interface Site {
  query<Row extends Record<string, unknown>>(query: SQLWrapper): Promise<readonly Row[]>
  plan(bundle: ContentExportBundle, request: Request): Promise<ContentImportPlan>
  start(bundle: ContentExportBundle, plan: ContentImportPlan): Promise<ContentImportSession>
  resume(bundle: ContentExportBundle, plan: ContentImportPlan, session: ContentImportSession, deps?: ContentImportDependencies): Promise<ContentImportSession>
  /** `between` runs when D1 has prepared its batch and not sent it yet. */
  publish(plan: ContentImportPlan, session: ContentImportSession, between?: () => Promise<unknown>, authorization?: ContentImportAuthorization): Promise<ContentImportSession>
  reverse(plan: ContentImportPlan, session: ContentImportSession, between?: () => Promise<unknown>, authorization?: ContentImportAuthorization): Promise<ContentImportSession>
  export(type: string): Promise<ContentExportBundle>
  /** How many statements D1 has run for the import. */
  statements?(): number
  /** Why D1 cannot take it. */
  tooBig?(bundle: ContentExportBundle, request: Request): Promise<string | undefined>
}

const planInput = ({ types, policy = 'mappedReplacement' }: Request) => ({ scope: { tenantKey: 'site', typeKeys: types }, conflictPolicy: policy })
const startInput = (plan: ContentImportPlan) => ({ plan, staging: { hostSessionId: crypto.randomUUID(), visibility: 'hiddenUntilPublish' as const }, operationId: crypto.randomUUID() })
const command = (plan: ContentImportPlan, session: ContentImportSession): ContentImportCommand => ({
  operationId: crypto.randomUUID(), expectedPlanHash: plan.planHash, expectedManifestHash: plan.manifestHash, scope: plan.scope,
  requiredAuthority: plan.requiredAuthority, expectedAuthorizationPolicyVersion: plan.authorizationPolicyVersion,
  expectedJournalVersion: session.journalVersion, expectedSection: session.nextSection, expectedOffset: session.nextOffset,
})
const permission = (plan: ContentImportPlan) => ({ scope: plan.scope, requiredAuthority: plan.requiredAuthority, expectedPolicyVersion: plan.authorizationPolicyVersion })
const reverseCommand = (plan: ContentImportPlan, session: ContentImportSession, back: ContentPublishedReversePlan) =>
  ({ ...command(plan, session), expectedReversePlanHash: back.reversePlanHash, expectedPublishedCorpusVersion: back.publishedCorpusVersion })

async function postgres(): Promise<Site> {
  const db = pglite(contentSchema)
  cleanups.push(() => db.$client.close())
  await pushSchema(db as never)
  const journal = createDbContentImportJournal()
  return {
    query: (query) => db.transaction((tx) => tx.execute(query)) as never,
    plan: (bundle, request) => db.transaction((tx) => planContentImport(tx, admin, request.authorization ?? allow, bundle, planInput(request))),
    start: (bundle, plan) => db.transaction((tx) => startContentImport(tx, admin, journal, allow, bundle, startInput(plan))),
    resume: (bundle, plan, session, deps = clean) => db.transaction((tx) => resumeContentImport(tx, admin, journal, allow, bundle, session.id, command(plan, session), deps)),
    publish: (plan, session, _between, authorization = allow) => db.transaction((tx) => publishContentImport(tx, admin, journal, authorization, undefined, session.id, command(plan, session))),
    reverse: (plan, session, _between, authorization = allow) => db.transaction(async (tx) => {
      const back = await planPublishedContentImportReverse(tx, admin, journal, authorization, session.id, permission(plan))
      return reversePublishedContentImport(tx, admin, journal, authorization, undefined, back, reverseCommand(plan, session, back))
    }),
    export: (type) => exported(db, type),
  }
}

async function d1(): Promise<Site> {
  const worker = new Miniflare({ modules: true, script: 'export default { fetch() { return new Response("ok") } }', d1Databases: ['DB'] })
  cleanups.push(() => worker.dispose())
  const binding = await worker.getD1Database('DB')
  const client = openprimD1(binding as never)
  await pushSchema(client as never)
  let sent = 0
  const db = { execute: (query: SQLWrapper) => { sent++; return client.execute(query) }, prepare: client.prepare } as never
  const commit = async (prepared: { items: Parameters<typeof client.batch>[0]; result: ContentImportSession }) => {
    sent += prepared.items.length
    await client.batch(prepared.items)
    return prepared.result
  }
  return {
    query: (query) => client.execute(query) as never,
    plan: (bundle, request) => planContentImport(db, admin, request.authorization ?? allow, bundle, planInput(request)),
    start: async (bundle, plan) => commit(await prepareStartContentImportD1(db, admin, allow, bundle, startInput(plan)) as never),
    resume: async (bundle, plan, session, deps = clean) => commit(await prepareResumeContentImportD1(db, admin, allow, bundle, session.id, command(plan, session), deps) as never),
    publish: async (plan, session, between, authorization = allow) => {
      const prepared = await preparePublishContentImportD1(db, admin, authorization, session.id, command(plan, session))
      await between?.()
      return commit(prepared as never)
    },
    reverse: async (plan, session, between, authorization = allow) => {
      const back = await planPublishedContentImportReverseD1(db, admin, authorization, session.id, permission(plan))
      const prepared = await prepareReversePublishedContentImportD1(db, admin, authorization, back, reverseCommand(plan, session, back))
      await between?.()
      return commit(prepared as never)
    },
    export: (type) => exported(client, type),
    statements: () => sent,
    tooBig: async (bundle, request) => (await previewContentImportD1(db, admin, allow, bundle, planInput(request))).tooBig,
  }
}

interface Parts {
  types?: { key: string; taxonomies?: string[]; statusKeys?: string[] | null; name?: string }[]
  statuses?: { key: string; label?: string }[]
  terms?: { id: string; taxonomy: string; name?: string; slug?: string }[]
  taxonomies?: string[]
  entries?: (Record<string, unknown> & { id: string; type: string })[]
  revisions?: (Record<string, unknown> & { id: string; entryId: string; type: string })[]
}
async function bundleOf(parts: Parts): Promise<ContentExportBundle> {
  const versioned = async (key: string, definition: unknown) => {
    const canonicalHash = await canonicalContentMigrationHash(definition as never)
    return { key, origin: 'db', version: 1, revision: 1, active: true, canonicalHash, definition, versions: [{ revision: 1, canonicalHash, definition, origin: 'db', createdAt: fixed }] }
  }
  const types = await Promise.all((parts.types ?? []).map(({ key, taxonomies = [], statusKeys = ['live'], name = key }) => {
    const book = bookType()
    return versioned(key, normalizeContentTypeDefinition({ ...book, key, taxonomies, statusKeys: statusKeys ?? undefined, labels: { ...book.labels, name }, rest: { ...book.rest, base: key } } as never))
  }))
  const statuses = await Promise.all((parts.statuses ?? [{ key: 'live' }]).map(({ key, label = key }) => versioned(key, normalizeContentStatusDefinition({
    key, label, published: true, internal: false, excludeFromSearch: false, publiclyQueryable: true, showInAdminAll: true,
    showInAdminStatusFilter: true, dateLabel: 'published', transitionInput: 'publishedAt',
  }))))
  return JSON.parse(JSON.stringify({
    version: 1, generatedAt: fixed, types, statuses,
    taxonomies: (parts.taxonomies ?? []).map((key) => ({ key, version: '1' })),
    terms: (parts.terms ?? []).map(({ id: termId, taxonomy, name = 'Term', slug = 'term' }) => ({ id: termId, taxonomy, slug, name, parentId: null, depth: 0, createdAt: fixed })),
    entries: (parts.entries ?? []).map((entry) => ({
      slug: `${entry.type}-entry`, title: 'Title', body: 'Body', status: 'live', visibility: 'public', publishedAt: fixed, author: 'admin', createdAt: fixed,
      updatedAt: fixed, parentId: null, menuOrder: 0, templateKey: null, excerpt: '', featuredMedia: null, commentStatus: 'open', pingStatus: 'closed',
      sticky: false, format: null, deletedAt: null, lastEditedBy: 'admin', typeDefinitionRevision: 1, statusDefinitionRevision: 1, termIds: [], ...entry,
    })),
    revisions: (parts.revisions ?? []).map((revision) => ({ seq: 1, title: 'Title', body: 'Body', slug: 'entry', termIds: [], editor: 'admin', createdAt: fixed, ...revision })),
  })) as ContentExportBundle
}

async function stage(site: Site, bundle: ContentExportBundle, request: Request) {
  const plan = await site.plan(bundle, request)
  expect(plan.conflicts).toEqual([])
  let session = await site.start(bundle, plan)
  while (session.state !== 'staged') session = await site.resume(bundle, plan, session)
  return { plan, session }
}
async function importAll(site: Site, bundle: ContentExportBundle, request: Request) {
  const { plan, session } = await stage(site, bundle, request)
  await site.publish(plan, session)
  return plan
}
const entryRow = async (site: Site, entryId: string) => (await site.query<{ type: string; title: string; body: string; visibility: string }>(
  sql`SELECT type, title, body, visibility FROM content_entries WHERE id = ${entryId}`))[0]
const asked = (plan: ContentImportPlan, type: string) => plan.requiredAuthority.find(({ typeKey }) => typeKey === type)?.branches ?? []

describe.each([['Postgres', postgres], ['D1', d1]] as const)('content import on %s', (_name, open) => {
  it('stores the clean HTML of entries and versions', async () => {
    const site = await open(), html = '<p>Text</p><script>run()</script>'
    const bundle = await bundleOf({
      types: [{ key: 'book' }], entries: [{ id: id(1), type: 'book', body: html }],
      revisions: [{ id: id(2), entryId: id(1), type: 'book', body: html, snapshot: { title: 'Before', body: html } }],
    })
    await importAll(site, bundle, { types: ['book'] })
    expect((await entryRow(site, id(1)))!.body).toBe('<p>Text</p>')
    const [version] = await site.query<{ body: string; snapshot: unknown }>(sql`SELECT body, snapshot FROM content_revisions WHERE id = ${id(2)}`)
    expect(version!.body).toBe('<p>Text</p>')
    expect(typeof version!.snapshot === 'string' ? JSON.parse(version!.snapshot) : version!.snapshot).toEqual({ title: 'Before', body: '<p>Text</p>' })
  }, 90_000)

  it('imports text without a sanitizer, and no HTML', async () => {
    for (const [body, refused] of [['Tom & Jerry', false], ['<b>Text</b>', true]] as const) {
      const site = await open(), bundle = await bundleOf({ types: [{ key: 'book' }], entries: [{ id: id(1), type: 'book', body }] })
      const plan = await site.plan(bundle, { types: ['book'] })
      const stageAll = async () => {
        let session = await site.start(bundle, plan)
        while (session.state !== 'staged') session = await site.resume(bundle, plan, session, {} as never)
        return site.publish(plan, session)
      }
      if (refused) await expect(stageAll()).rejects.toMatchObject({ code: 'validation', field: 'sanitize' })
      else await stageAll()
      expect((await entryRow(site, id(1)))?.body).toBe(refused ? undefined : body)
    }
  }, 90_000)

  it('puts new entries on the last version of a definition that went back to what it was', async () => {
    const site = await open(), types = [{ key: 'book' }]
    await importAll(site, await bundleOf({ types, entries: [{ id: id(1), type: 'book' }] }), { types: ['book'] })
    await site.query(sql`INSERT INTO content_definition_versions (definition_kind, definition_key, revision, canonical_hash, definition, origin, created_at)
      SELECT definition_kind, definition_key, 3, canonical_hash, definition, origin, created_at FROM content_definition_versions WHERE definition_kind = 'type' AND definition_key = 'book'`)
    await site.query(sql`UPDATE content_type_definitions SET current_revision = 3, version = 3 WHERE key = 'book'`)
    const plan = await site.plan(await bundleOf({ types, entries: [{ id: id(2), type: 'book', slug: 'second' }] }), { types: ['book'], policy: 'preserve' })
    expect(plan.conflicts).toEqual([])
    expect(plan.mappings['type:book@1' as never]).toBe('3')
  }, 90_000)

  it('asks for readProtected when it is published and taken back, also when the import does not name it', async () => {
    const site = await open(), request = { types: ['book'] }, types = [{ key: 'book' }]
    await importAll(site, await bundleOf({ types, entries: [{ id: id(1), type: 'book' }] }), request)
    const { plan, session } = await stage(site, await bundleOf({ types, entries: [{ id: id(1), type: 'book', title: 'New' }] }), request)
    await site.query(sql`INSERT INTO content_password_credentials (entry_id, credential_version, credential, created_at, updated_at) VALUES (${id(1)}, 'one', 'hash', ${fixed}, ${fixed})`)
    expect(asked(plan, 'book')).not.toContain('readProtected')
    const without: ContentImportAuthorization = { assert: async (_db, _actor, _action, { requiredAuthority }) => {
      if (requiredAuthority.some(({ branches }) => branches.includes('readProtected'))) throw new Error('not allowed')
      return { policyVersion: 'policy-1' }
    } }
    const title = async () => (await entryRow(site, id(1)))!.title
    await expect(site.publish(plan, session, undefined, without)).rejects.toMatchObject({ code: 'authorization' })
    expect(await title()).toBe('Title')
    const published = await site.publish(plan, session)
    await expect(site.reverse(plan, published, undefined, without)).rejects.toMatchObject({ code: 'authorization' })
    expect(await title()).toBe('New')
    await site.reverse(plan, published)
    expect(await title()).toBe('Title')
  }, 90_000)

  it('says so when two entries of the file would replace the same one', async () => {
    const site = await open(), request = { types: ['book'] }, types = [{ key: 'book' }]
    await importAll(site, await bundleOf({ types, entries: [{ id: id(1), type: 'book', slug: 'one' }] }), request)
    const file = await bundleOf({ types, entries: [{ id: id(1), type: 'book', slug: 'moved' }, { id: id(2), type: 'book', slug: 'one' }] })
    expect((await site.plan(file, request)).conflicts).toMatchObject([{ code: 'entry-conflict-ambiguous' }])
    expect((await site.plan(file, { ...request, policy: 'preserve' })).conflicts).toEqual([])
  }, 90_000)

  it('checks the picture of an entry as other writes do', async () => {
    const site = await open(), featuredMedia = { id: 'photo-1', kind: 'image' }
    const bundle = await bundleOf({ types: [{ key: 'book' }], entries: [{ id: id(1), type: 'book', featuredMedia }] })
    const plan = await site.plan(bundle, { types: ['book'] })
    let session = await site.start(bundle, plan)
    while (session.nextSection !== 'entry') session = await site.resume(bundle, plan, session)
    await expect(site.resume(bundle, plan, session)).rejects.toMatchObject({ code: 'validation', field: 'capabilities.validateMediaRef' })
    const checking = (validateMediaRef: (ref: unknown) => Promise<void>) => ({ ...clean, capabilities: { validateMediaRef } })
    await expect(site.resume(bundle, plan, session, checking(async () => { throw new Error('unknown') }))).rejects.toMatchObject({ code: 'validation', field: `entry:${id(1)}` })
    const checked: unknown[] = []
    while (session.state !== 'staged') session = await site.resume(bundle, plan, session, checking(async (ref) => { checked.push(ref) }))
    await site.publish(plan, session)
    expect(checked).toEqual([featuredMedia])

    for (const wrong of [{ url: 'https://example.com/a.png' }, { id: 'photo-1', width: 100 }, 'photo-1']) {
      const refused = await bundleOf({ types: [{ key: 'book' }], entries: [{ id: id(2), type: 'book', slug: 'other', featuredMedia: wrong }] })
      await expect(site.plan(refused, { types: ['book'] })).rejects.toMatchObject({ code: 'validation' })
    }
  }, 90_000)

  it('exports that an entry has a password, and brings it back private where the password is not known', async () => {
    const site = await open()
    await importAll(site, await bundleOf({ types: [{ key: 'book' }], entries: [{ id: id(1), type: 'book' }, { id: id(2), type: 'book', slug: 'open' }] }), { types: ['book'] })
    await site.query(sql`INSERT INTO content_password_credentials (entry_id, credential_version, credential, created_at, updated_at) VALUES (${id(1)}, 'v1', 'stored-hash', ${fixed}, ${fixed})`)
    const exported = await site.export('book')
    expect(exported.entries).toMatchObject([{ id: id(1), passwordProtected: true }, { id: id(2) }])
    expect(exported.entries[1]).not.toHaveProperty('passwordProtected')
    expect(JSON.stringify(exported)).not.toContain('stored-hash')

    const other = await open(), plan = await importAll(other, exported, { types: ['book'] })
    expect(plan.counts).toMatchObject({ entries: 2, locked: 1 })
    expect((await entryRow(other, id(1)))!.visibility).toBe('private')
    expect((await entryRow(other, id(2)))!.visibility).toBe('public')

    await importAll(site, exported, { types: ['book'] })
    expect((await entryRow(site, id(1)))!.visibility).toBe('public')
    expect(await site.query(sql`SELECT entry_id FROM content_password_credentials`)).toHaveLength(1)
  }, 90_000)

  it('asks for the right to read a protected entry that it replaces', async () => {
    const site = await open(), types = [{ key: 'book' }, { key: 'page' }]
    await importAll(site, await bundleOf({ types, entries: [{ id: id(1), type: 'book' }] }), { types: ['book', 'page'] })
    const same = await bundleOf({ types, entries: [{ id: id(1), type: 'book' }] }), moved = await bundleOf({ types, entries: [{ id: id(1), type: 'page' }] })
    const rightsFor = async (bundle: ContentExportBundle) => asked(await site.plan(bundle, { types: ['book', 'page'] }), 'book')
    for (const bundle of [same, moved]) expect(await rightsFor(bundle)).not.toContain('readProtected')
    await site.query(sql`INSERT INTO content_password_credentials (entry_id, credential_version, credential, created_at, updated_at) VALUES (${id(1)}, 'v1', 'stored-hash', ${fixed}, ${fixed})`)
    for (const bundle of [same, moved]) expect(await rightsFor(bundle)).toContain('readProtected')
    expect(asked(await site.plan(same, { types: ['book', 'page'], policy: 'preserve' }), 'book')).not.toContain('readProtected')
  }, 90_000)

  it('starts only with the plan for its bundle', async () => {
    const site = await open(), bundle = await bundleOf({ types: [{ key: 'book' }], entries: [{ id: id(1), type: 'book' }] })
    const plan = await site.plan(bundle, { types: ['book'] })
    const changed = async (over: Partial<ContentImportPlan>) => {
      const { planHash: _planHash, ...rest } = { ...plan, ...over }
      return { ...rest, planHash: await canonicalContentMigrationHash(rest as never) }
    }
    expect((await changed({})).planHash).toBe(plan.planHash)
    const other = await changed({ mappings: { ...plan.mappings, [`entry:${id(1)}`]: id(9) } })
    const less = await changed({ requiredAuthority: [{ typeKey: 'book', branches: [] }] })
    for (const each of [other, less]) await expect(site.start(bundle, each)).rejects.toMatchObject({ code: 'stale-plan' })
    await expect(site.start(bundle, plan)).resolves.toMatchObject({ state: 'validated' })
  }, 90_000)

  it('leaves an entry of another content type alone', async () => {
    const site = await open()
    await importAll(site, await bundleOf({ types: [{ key: 'page' }], entries: [{ id: id(1), type: 'page' }] }), { types: ['page'] })
    const bundle = await bundleOf({ types: [{ key: 'book' }], entries: [{ id: id(1), type: 'book', title: 'Other' }] })
    const plan = await site.plan(bundle, { types: ['book'] })
    expect(plan.conflicts).toMatchObject([{ code: 'entry-conflict', fieldPath: `entry:${id(1)}` }])
    await expect(site.start(bundle, plan)).rejects.toMatchObject({ code: 'conflict' })
    expect(await entryRow(site, id(1))).toMatchObject({ type: 'page', title: 'Title' })
  }, 90_000)

  it('leaves it alone too when it appears before the import is published', async () => {
    const site = await open(), bundle = await bundleOf({ types: [{ key: 'book' }], entries: [{ id: id(1), type: 'book', title: 'Other' }] })
    const { plan, session } = await stage(site, bundle, { types: ['book'] })
    await site.query(sql`INSERT INTO content_entries (id, slug, type, title, body, status, visibility, author, created_at, updated_at, last_edited_by)
      VALUES (${id(1)}, 'mine', 'page', 'Mine', '', 'live', 'public', 'writer', ${fixed}, ${fixed}, 'writer')`)
    await expect(site.publish(plan, session)).rejects.toThrow()
    expect(await entryRow(site, id(1))).toMatchObject({ type: 'page', title: 'Mine' })
  }, 90_000)

  it('publishes and takes back many rows, whatever order their ids have', async () => {
    const site = await open(), request = { types: ['book'] }, taxonomies = ['topic', 'place'], term = (n: number, taxonomy: string, parent: number | null, depth: number) => ({ id: id(n), taxonomy, slug: `term-${n}`, name: 'Term', parentId: parent === null ? null : id(parent), depth, createdAt: fixed })
    await importAll(site, await bundleOf({ types: [{ key: 'book', taxonomies }], taxonomies, entries: [{ id: id(20), type: 'book', slug: 'before', title: 'Before' }], revisions: [{ id: id(40), entryId: id(20), type: 'book' }] }), request)
    const bundle = { ...await bundleOf({
      types: [{ key: 'book', taxonomies }], taxonomies,
      entries: [20, 21, 22].map((n) => ({ id: id(n), type: 'book', slug: `book-${n}`, termIds: [id(3), id(1)] })),
      revisions: [[33, 21], [32, 22], [31, 20]].map(([n, entry]) => ({ id: id(n!), entryId: id(entry!), type: 'book' })),
    }), terms: [term(3, 'topic', null, 0), term(2, 'topic', 3, 1), term(1, 'place', null, 0)] } as unknown as ContentExportBundle
    const state = async () => [
      await site.query(sql`SELECT id, slug, title FROM content_entries ORDER BY id`), await site.query(sql`SELECT id, parent_id AS parent FROM taxonomy_terms ORDER BY id`),
      await site.query(sql`SELECT entity_id AS entry, term_id AS term FROM taxonomy_assignments ORDER BY entity_id, term_id`), await site.query(sql`SELECT id, entry_id AS entry FROM content_revisions ORDER BY id`),
    ]
    const before = await state(), { plan, session } = await stage(site, bundle, request), published = await site.publish(plan, session)
    expect((await state()).map((rows) => rows.length)).toEqual([3, 3, 6, 4])
    await site.reverse(plan, published)
    expect(await state()).toEqual(before)
  }, 90_000)

  it('leaves a term of another taxonomy alone', async () => {
    const site = await open()
    await importAll(site, await bundleOf({ types: [{ key: 'page', taxonomies: ['dept'] }], taxonomies: ['dept'], terms: [{ id: id(5), taxonomy: 'dept' }] }), { types: ['page'] })
    const bundle = await bundleOf({ types: [{ key: 'book', taxonomies: ['topic'] }], taxonomies: ['topic'], terms: [{ id: id(5), taxonomy: 'topic', name: 'Changed' }] })
    const plan = await site.plan(bundle, { types: ['book'] })
    expect(plan.conflicts).toMatchObject([{ code: 'term-conflict', fieldPath: `term:${id(5)}` }])
  }, 90_000)

  it('refuses a taxonomy that no content type of the import uses', async () => {
    const site = await open(), bundle = await bundleOf({ types: [{ key: 'book' }], taxonomies: ['dept'], terms: [{ id: id(5), taxonomy: 'dept' }] })
    await expect(site.plan(bundle, { types: ['book'] })).rejects.toMatchObject({ code: 'validation', field: 'taxonomy:dept' })
  }, 90_000)

  it('does not change a status or a type that entries outside the import use', async () => {
    const site = await open()
    await importAll(site, await bundleOf({ types: [{ key: 'page' }], entries: [{ id: id(1), type: 'page' }] }), { types: ['page'] })
    const status = await site.plan(await bundleOf({ types: [{ key: 'book' }], statuses: [{ key: 'live', label: 'Changed' }] }), { types: ['book'] })
    expect(status.conflicts).toMatchObject([{ code: 'status-in-use', fieldPath: 'status:live' }])
    const type = await site.plan(await bundleOf({ types: [{ key: 'page', name: 'Changed' }] }), { types: ['page'] })
    expect(type.conflicts).toMatchObject([{ code: 'type-in-use', fieldPath: 'type:page' }])
    const both = await site.plan(await bundleOf({ types: [{ key: 'page', name: 'Changed' }], entries: [{ id: id(1), type: 'page' }] }), { types: ['page'] })
    expect(both.conflicts).toEqual([])
  }, 90_000)

  it('looks again when it is published, and when it is reversed', async () => {
    const site = await open(), pages = await bundleOf({ types: [{ key: 'page' }] })
    await importAll(site, pages, { types: ['page'] })
    const { plan, session } = await stage(site, await bundleOf({ types: [{ key: 'book' }], statuses: [{ key: 'live', label: 'Changed' }, { key: 'fresh' }], entries: [{ id: id(1), type: 'book' }] }), { types: ['book'] })
    const revision = async () => Number((await site.query<{ revision: number | string }>(sql`SELECT current_revision AS revision FROM content_status_definitions WHERE key = 'live'`))[0]!.revision)
    const write = (status = 'live') => site.query(sql`INSERT INTO content_entries (id, slug, type, title, body, status, visibility, author, created_at, updated_at, last_edited_by)
      VALUES (${id(2)}, 'mine', 'page', 'Mine', '', ${status}, 'public', 'writer', ${fixed}, ${fixed}, 'writer')`)
    const forget = () => site.query(sql`DELETE FROM content_entries WHERE id = ${id(2)}`)
    await write()
    await expect(site.publish(plan, session)).rejects.toMatchObject({ code: 'conflict', field: 'status' })
    await forget()
    if (site.statements) {
      await expect(site.publish(plan, session, () => write())).rejects.toThrow()
      await forget()
    }
    expect([await revision(), await entryRow(site, id(1))]).toEqual([1, undefined])
    const published = await site.publish(plan, session)
    expect([published.state, await revision(), (await entryRow(site, id(1)))?.type]).toEqual(['published', 2, 'book'])

    for (const status of ['live', 'fresh']) {
      await write(status)
      await expect(site.reverse(plan, published), status).rejects.toMatchObject({ code: 'conflict', field: 'status' })
      await forget()
    }
    if (site.statements) {
      await expect(site.reverse(plan, published, () => write())).rejects.toThrow()
      await forget()
    }
    expect([await revision(), (await entryRow(site, id(1)))?.type]).toEqual([2, 'book'])
    expect((await site.reverse(plan, published)).state).toBe('reversed')
    expect([await revision(), await entryRow(site, id(1))]).toEqual([1, undefined])
  }, 90_000)

  it('puts back what an import replaced, with its pictures and versions', async () => {
    const site = await open(), request = { types: ['book'] }
    const json = (value: unknown) => typeof value === 'string' && /^[[{"]/.test(value) ? JSON.parse(value) as unknown : value
    const state = async () => {
      const rows = await Promise.all([
        site.query(sql`SELECT key, origin, version, current_revision, canonical_hash, definition FROM content_type_definitions ORDER BY key`),
        site.query(sql`SELECT key, origin, version, current_revision, canonical_hash, definition FROM content_status_definitions ORDER BY key`),
        site.query(sql`SELECT id, title, body, status, featured_media, type_definition_revision, status_definition_revision FROM content_entries ORDER BY id`),
        site.query(sql`SELECT id, title, body, term_ids, snapshot FROM content_revisions ORDER BY id`),
      ])
      return rows.map((table) => table.map((row) => Object.fromEntries(Object.entries(row).map(([name, value]) => [name, json(value)]))))
    }
    const picture = (name: string) => site.query(sql`UPDATE content_entries SET featured_media = ${JSON.stringify({ id: name, kind: 'image' })} WHERE id = ${id(1)}`)
    const revisions = [{ id: id(50), entryId: id(1), type: 'book', snapshot: { title: 'Older', body: 'Older' } }]
    await importAll(site, await bundleOf({ types: [{ key: 'book' }], entries: [{ id: id(1), type: 'book' }], revisions }), request)
    await picture('first')
    const changed = await bundleOf({ types: [{ key: 'book', name: 'Changed' }], statuses: [{ key: 'live', label: 'Changed' }], entries: [{ id: id(1), type: 'book', title: 'New' }], revisions })
    // The second time, it also replaces the version that the first time created.
    for (const round of ['once', 'twice']) {
      const before = await state(), { plan, session } = await stage(site, changed, request), published = await site.publish(plan, session)
      expect((await entryRow(site, id(1)))!.title, round).toBe('New')
      expect(await state(), round).not.toEqual(before)
      expect((await site.reverse(plan, published)).state, round).toBe('reversed')
      expect(await state(), round).toEqual(before)
      await importAll(site, changed, request)
      await picture('second')
    }
  }, 90_000)

  it('keeps the date of creation of an entry and a term that are here under another id', async () => {
    const site = await open(), request = { types: ['book'] }, taxonomies = ['topic'], made = '2020-01-02T03:04:05.000Z'
    const file = (n: number, title: string) => bundleOf({
      types: [{ key: 'book', taxonomies }], taxonomies, terms: [{ id: id(n + 1), taxonomy: 'topic', name: title }], entries: [{ id: id(n), type: 'book', title, termIds: [id(n + 1)] }],
    })
    const rows = async () => [
      ...await site.query<{ id: string; title: string; made: string }>(sql`SELECT id, title, created_at AS made FROM content_entries`),
      ...await site.query<{ id: string; title: string; made: string }>(sql`SELECT id, name AS title, created_at AS made FROM taxonomy_terms`),
    ].map((row) => ({ ...row, made: new Date(row.made).toISOString() }))
    await importAll(site, await file(1, 'Here'), request)
    for (const table of ['content_entries', 'taxonomy_terms']) await site.query(sql`UPDATE ${sql.identifier(table)} SET created_at = ${made}`)
    const { plan, session } = await stage(site, await file(10, 'New'), request), published = await site.publish(plan, session)
    expect(await rows()).toEqual([{ id: id(1), title: 'New', made }, { id: id(2), title: 'New', made }])
    expect((await site.reverse(plan, published)).state).toBe('reversed')
    expect(await rows()).toEqual([{ id: id(1), title: 'Here', made }, { id: id(2), title: 'Here', made }])
  }, 90_000)

  it('asks for the rights on every content type that a changed status or term belongs to', async () => {
    const site = await open(), taxonomies = ['topic'], statuses = [{ key: 'live' }, { key: 'review' }], statusKeys = ['live', 'review']
    await importAll(site, await bundleOf({ types: [{ key: 'page', taxonomies, statusKeys }], statuses, taxonomies, terms: [{ id: id(5), taxonomy: 'topic' }] }), { types: ['page'] })
    const same = await site.plan(await bundleOf({ types: [{ key: 'book', taxonomies, statusKeys }], statuses, taxonomies, terms: [{ id: id(5), taxonomy: 'topic' }] }), { types: ['book'] })
    expect(asked(same, 'page')).toEqual([])

    const term = await bundleOf({ types: [{ key: 'book', taxonomies, statusKeys }], statuses, taxonomies, terms: [{ id: id(5), taxonomy: 'topic', name: 'Changed' }] })
    expect(asked(await site.plan(term, { types: ['book'] }), 'page')).toEqual(['manageTerms'])
    const status = await bundleOf({ types: [{ key: 'book', taxonomies, statusKeys }], statuses: [{ key: 'live' }, { key: 'review', label: 'Changed' }], taxonomies })
    expect(asked(await site.plan(status, { types: ['book'] }), 'page')).toEqual(['manageType', 'migrateAll'])
    // The entries of a type without a list of its own can have every status.
    await importAll(site, await bundleOf({ types: [{ key: 'memo', statusKeys: null }] }), { types: ['memo'] })
    expect(asked(await site.plan(status, { types: ['book'] }), 'memo')).toEqual(['manageType', 'migrateAll'])

    const onlyBooks: ContentImportAuthorization = { assert: async (_db, _actor, _action, input) => {
      if (input.requiredAuthority.some(({ typeKey }) => typeKey !== 'book')) throw new Error('not allowed')
      return { policyVersion: 'policy-1' }
    } }
    for (const bundle of [term, status]) await expect(site.plan(bundle, { types: ['book'], authorization: onlyBooks })).rejects.toMatchObject({ code: 'authorization' })
  }, 90_000)
})

it('starts a large import on D1 with few statements, and says the size of one that does not fit', async () => {
  const site = await d1(), request = { types: ['book'] }, some = (count: number) => Array.from({ length: count }, (_, index) => index)
  const file = (terms: number, entries: number, revisions: number) => bundleOf({
    types: [{ key: 'book', taxonomies: ['topic'] }], taxonomies: ['topic'],
    terms: some(terms).map((n) => ({ id: id(10_000 + n), taxonomy: 'topic', slug: `term-${n}` })),
    entries: some(entries).map((n) => ({ id: id(20_000 + n), type: 'book', slug: `book-${n}` })),
    revisions: some(revisions).map((n) => ({ id: id(30_000 + n), entryId: id(20_000 + n), type: 'book' })),
  })
  const large = await bundleOf({ types: [{ key: 'book' }], entries: [{ id: id(1), type: 'book', body: 'x'.repeat(1_960_000) }] }), size = /entry .* takes 1\.97 MB of 1\.95 MB in one row/
  const tooBig = await site.tooBig!(large, request)
  expect(tooBig).toMatch(size)
  await expect(site.start(large, await site.plan(large, request))).rejects.toMatchObject({ code: 'limit', detail: tooBig })

  const bundle = await file(101, 110, 20), first = site.statements!()
  expect(await site.tooBig!(bundle, request)).toBeUndefined()
  const plan = await site.plan(bundle, request), before = site.statements!()
  expect(before - first).toBeLessThan(100)
  let session = await site.start(bundle, plan)
  expect(session).toMatchObject({ state: 'validated' })
  expect(site.statements!() - before).toBeLessThan(50)

  while (session.state !== 'staged') session = await site.resume(bundle, plan, session)
  const staged = site.statements!(), published = await site.publish(plan, session)
  expect(site.statements!() - staged).toBeLessThan(50)
  const written = async () => (await site.query(sql`SELECT (SELECT COUNT(*) FROM taxonomy_terms) AS terms, (SELECT COUNT(*) FROM content_entries) AS entries, (SELECT COUNT(*) FROM content_revisions) AS revisions`))[0]
  expect(await written()).toEqual({ terms: 101, entries: 110, revisions: 20 })
  await site.reverse(plan, published)
  expect(await written()).toEqual({ terms: 0, entries: 0, revisions: 0 })
}, 120_000)

it('takes back terms with others below them, and finishes an import on D1 whose batches are still in the journal', async () => {
  const site = await d1(), request = { types: ['book'] }, taxonomies = ['topic'], level = (n: number, depth: number) => ({ id: id(n), taxonomy: 'topic', slug: `term-${n}`, name: 'Term', parentId: depth ? id(n - 1) : null, depth, createdAt: fixed })
  const bundle = { ...await bundleOf({ types: [{ key: 'book', taxonomies }], taxonomies, entries: [{ id: id(10), type: 'book', termIds: [id(3)] }] }), terms: [level(1, 0), level(2, 1), level(3, 2)] } as unknown as ContentExportBundle
  const { plan, session } = await stage(site, bundle, request)
  const rows = await site.query<{ payload: string }>(sql`SELECT payload FROM content_lifecycle_journal WHERE kind = 'content:import:batch' ORDER BY operation_id`), batches = rows.map(({ payload }) => JSON.parse(payload) as { batch: number; staged: unknown })
  const [journal] = await site.query<{ payload: string }>(sql`SELECT payload FROM content_import_journal WHERE import_id = ${session.id}`), stored = JSON.parse(journal!.payload) as Record<string, unknown>
  expect([stored.batches, batches.length]).toEqual([[], 5])
  await site.query(sql`UPDATE content_import_journal SET payload = ${JSON.stringify({ ...stored, batches: batches.map(({ batch, staged }) => ({ batch, beforeImage: staged })) })} WHERE import_id = ${session.id}`)
  await site.query(sql`DELETE FROM content_lifecycle_journal WHERE kind = 'content:import:batch'`)
  const published = await site.publish(plan, session), count = async () => Number((await site.query<{ count: number }>(sql`SELECT COUNT(*) AS count FROM taxonomy_terms`))[0]!.count)
  expect([published.state, await count()]).toEqual(['published', 3])
  expect([(await site.reverse(plan, published)).state, await count()]).toEqual(['reversed', 0])
}, 120_000)
