import { sql, type SQLWrapper } from 'drizzle-orm'
import { Miniflare } from 'miniflare'
import { afterEach, describe, expect, it } from 'vitest'
import { createD1Client } from '@openprim/db/sqlite/d1'
import { fieldsRequestHash, type CodeFieldsRegistrySnapshot } from './definition-lifecycle.js'
import {
  parseFieldsImport,
  planFieldsImport,
  planFieldsImportD1,
  preparePublishFieldsImportD1,
  prepareResumeFieldsImportD1,
  prepareStartFieldsImportD1,
  publishFieldsImport,
  resumeFieldsImport,
  startFieldsImport,
  type FieldsExportManifest,
  type FieldsImportCommand,
  type FieldsImportJournal,
  type FieldsImportPlan,
  type FieldsImportRemappers,
} from './import.js'
import { fieldsMigrationSql, fieldsRecursiveEavForwardMigrationSql } from './migrate.js'
import { makePgHarness } from './pg-harness.js'
import { fieldsRuntimeMigrationSql } from './revisions.js'
import { canonicalFieldGroupHash, type FieldGroup, type FieldsSchema } from './schema.js'
import { readFlatFieldValues } from './store.js'
import { createFieldTypeRegistry, type FieldsAction, type FieldsContext } from './types.js'

const stamp = '2026-08-22T00:00:00.000Z'
const limits = { maxBytes: 1024 * 1024, maxDefinitions: 100, maxEntities: 100, maxRevisions: 100, maxBlockNodes: 1000, maxDepth: 24 }
const registry = createFieldTypeRegistry()
const remappers = { entity: async (value: unknown) => value, user: async (id: string) => id, media: async (value: unknown) => value, term: async (value: unknown) => value, reusableBlock: async (id: string) => id } as unknown as FieldsImportRemappers
const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => { await Promise.all(cleanups.splice(0).map((cleanup) => cleanup())) })

/** An administrator, except for what `refuse` names and the capabilities that are left out. */
function person({ capabilities = ['owner', 'write'], refuse = () => false, refuseTypes = [] }: {
  capabilities?: string[]; refuse?: (action: FieldsAction, ref: { entityType: string; entityId: string }) => boolean; refuseTypes?: string[]
} = {}): FieldsContext {
  return {
    sanitizer: { sanitizeHtml: (html) => html.replace(/<script>.*?<\/script>/g, '') },
    principal: { id: 'importer', capabilities: new Set(capabilities) },
    authorization: {
      assert: (_principal: unknown, action: FieldsAction, ref: { entityType: string; entityId: string }) => { if (refuse(action, ref)) throw new Error('not allowed') },
      assertDefinitionMigration: (_principal: unknown, types: readonly string[]) => {
        if (types.some((type) => refuseTypes.includes(type))) throw new Error('not allowed')
        return { policyVersion: 'policy-1' }
      },
    },
  }
}

interface Site {
  query<Row>(query: SQLWrapper): Promise<readonly Row[]>
  plan(manifest: FieldsExportManifest, context: FieldsContext, types?: string[]): Promise<FieldsImportPlan>
  run(plan: FieldsImportPlan, context: FieldsContext): Promise<FieldsImportJournal>
}
async function code(): Promise<CodeFieldsRegistrySnapshot> {
  const content = { version: 'code-1', groups: [], optionsPages: [], blocks: [] }
  return { ...content, canonicalHash: await fieldsRequestHash(content) }
}
const parse = (manifest: FieldsExportManifest) => parseFieldsImport(new TextEncoder().encode(JSON.stringify(manifest)), limits, registry)
const scopeOf = (types: string[]) => ({ tenantKey: 'site', entityTypes: types })
const command = (plan: FieldsImportPlan, journal?: FieldsImportJournal): FieldsImportCommand => ({
  operationId: crypto.randomUUID(), expectedPlanId: plan.planId, expectedManifestHash: plan.manifestHash, scope: plan.scope,
  expectedJournalVersion: journal?.version ?? null, expectedSection: journal?.nextSection ?? null, expectedOffset: journal?.nextOffset ?? null,
})
const staging = () => ({ hostSessionId: crypto.randomUUID(), visibility: 'hiddenUntilPublish' as const })

async function postgres(): Promise<Site> {
  const { db, teardown } = await makePgHarness()
  cleanups.push(teardown)
  for (const statement of fieldsMigrationSql().split(';').map((each) => each.trim()).filter(Boolean)) await db.execute(sql.raw(statement))
  for (const statement of [...fieldsRecursiveEavForwardMigrationSql('postgres'), ...fieldsRuntimeMigrationSql('postgres')]) await db.execute(sql.raw(statement))
  const snapshot = await code()
  return {
    query: (query) => db.transaction((tx) => tx.execute(query)) as never,
    plan: async (manifest, context, types = ['content']) => {
      const parsed = await parse(manifest)
      return db.transaction((tx) => planFieldsImport(tx, scopeOf(types), parsed, 'replaceMapped', remappers, registry, snapshot, context))
    },
    run: async (plan, context) => {
      let journal = await db.transaction((tx) => startFieldsImport(tx, plan, staging(), command(plan), registry, snapshot, context))
      while (journal.state !== 'staged') { const at = journal; journal = await db.transaction((tx) => resumeFieldsImport(tx, at.importId, 50, command(plan, at), registry, snapshot, context)) }
      return db.transaction((tx) => publishFieldsImport(tx, journal.importId, command(plan, journal), registry, snapshot, context))
    },
  }
}

async function d1(): Promise<Site> {
  const worker = new Miniflare({ modules: true, script: 'export default { fetch() { return new Response(null) } }', d1Databases: ['DB'] })
  cleanups.push(() => worker.dispose())
  const binding = await worker.getD1Database('DB')
  await binding.exec('CREATE TABLE field_values (id TEXT PRIMARY KEY); CREATE TABLE field_groups (id TEXT PRIMARY KEY);')
  const statements = [...fieldsRecursiveEavForwardMigrationSql('d1'), ...fieldsRuntimeMigrationSql('d1')]
  for (let at = 0; at < statements.length; at += 50) await binding.batch(statements.slice(at, at + 50).map((statement) => binding.prepare(statement)))
  const db = createD1Client<FieldsSchema>(binding), snapshot = await code()
  const commit = async ({ items, result }: { items: Parameters<typeof db.batch>[0]; result: FieldsImportJournal }) => { await db.batch(items); return result }
  return {
    query: (query) => db.execute(query) as never,
    plan: async (manifest, context, types = ['content']) => planFieldsImportD1(db, scopeOf(types), await parse(manifest), 'replaceMapped', remappers, registry, snapshot, context),
    run: async (plan, context) => {
      let journal = await commit(await prepareStartFieldsImportD1(db, plan, staging(), command(plan), registry, snapshot, context))
      while (journal.state !== 'staged') journal = await commit(await prepareResumeFieldsImportD1(db, journal.importId, 50, command(plan, journal), registry, snapshot, context))
      return commit(await preparePublishFieldsImportD1(db, journal.importId, command(plan, journal), registry, snapshot, context))
    },
  }
}

const profile = (title = 'Profile'): FieldGroup => ({
  key: 'profile', title, active: true, location: [[{ parameter: 'entityType', operator: 'eq', value: 'content' }]],
  fields: [
    { key: 'text', name: 'text', label: 'Text', type: 'richText', settings: {} },
    { key: 'rows', name: 'rows', label: 'Rows', type: 'repeater', settings: { fields: [{ key: 'text', name: 'text', label: 'Text', type: 'richText', settings: {} }] } },
  ],
} as FieldGroup)
const page = (title: string, capability = 'owner') => ({ key: 'site', title, readCapability: capability, writeCapability: capability === 'owner' ? 'write' : capability, manageCapability: capability })
async function manifestOf(parts: { groups?: FieldGroup[]; pages?: ReturnType<typeof page>[]; blocks?: unknown } & Partial<Pick<FieldsExportManifest, 'entities' | 'revisions' | 'options'>>): Promise<FieldsExportManifest> {
  const { groups = [], pages = [], ...rest } = parts
  const versions = await Promise.all(groups.map(async (group) => ({ groupKey: group.key, revision: 1, canonicalHash: await canonicalFieldGroupHash(group), definition: group, createdAt: stamp, origin: 'db' as const })))
  return { version: 1, definitions: { groups, versions, optionsPages: pages, blocks: [], blockVersions: [] }, omissions: [], ...rest } as FieldsExportManifest
}

describe.each([['Postgres', postgres], ['D1', d1]] as const)('fields import on %s', (_name, open) => {
  it('needs the right to manage each definition that it writes', async () => {
    const site = await open(), manifest = await manifestOf({ groups: [profile()], pages: [page('Site')] })
    for (const entityType of ['fields-group-definition', 'fields-options-definition']) {
      const limited = person({ refuse: (action, ref) => action === 'manageDefinitions' && ref.entityType === entityType })
      await expect(site.plan(manifest, limited)).rejects.toMatchObject({ code: 'access-denied' })
      await expect(site.run(await site.plan(manifest, person()), limited)).rejects.toMatchObject({ code: 'access-denied' })
    }
    await expect(site.run(await site.plan(manifest, person()), person())).resolves.toMatchObject({ state: 'published' })
  }, 90_000)

  it('needs that right too for versions that come without their definition', async () => {
    const site = await open(), full = await manifestOf({ groups: [profile()] }), limited = person({ refuse: (action, ref) => action === 'manageDefinitions' && ref.entityType === 'fields-group-definition' })
    const manifest = { ...full, definitions: { ...full.definitions, groups: [] } }
    await expect(site.plan(manifest, limited)).rejects.toMatchObject({ code: 'access-denied' })
    await expect(site.run(await site.plan(manifest, person()), limited)).rejects.toMatchObject({ code: 'access-denied' })
    await site.run(await site.plan(full, person()), person())
    await expect(site.plan(manifest, limited)).resolves.toMatchObject({ policy: 'replaceMapped' })
  }, 90_000)

  it('changes an options page only for a person who may manage it', async () => {
    const site = await open(), owner = person()
    await site.run(await site.plan(await manifestOf({ pages: [page('Site')] }), owner), owner)
    const other = person({ capabilities: ['mine'] })
    await expect(site.plan(await manifestOf({ pages: [page('Changed', 'mine')] }), other)).rejects.toMatchObject({ code: 'access-denied' })
    await expect(site.plan(await manifestOf({ pages: [page('Site')] }), other)).resolves.toMatchObject({ policy: 'replaceMapped' })
    await expect(site.plan(await manifestOf({ pages: [page('Changed', 'mine')] }), owner)).resolves.toMatchObject({ policy: 'replaceMapped' })
  }, 90_000)

  it('switches an options page on again only for a person who may manage it', async () => {
    const site = await open(), owner = person(), manifest = await manifestOf({ pages: [page('Site')] })
    await site.run(await site.plan(manifest, owner), owner)
    await site.query(sql`UPDATE field_options_definitions SET active = false WHERE key = 'site'`)
    await expect(site.plan(manifest, person({ capabilities: ['mine'] }))).rejects.toMatchObject({ code: 'access-denied' })
    await expect(site.plan(manifest, owner)).resolves.toMatchObject({ policy: 'replaceMapped' })
  }, 90_000)

  it('writes the values of an options page only for a person who may', async () => {
    const site = await open()
    const manifest = await manifestOf({ groups: [profile()], pages: [page('Site')], options: [{ pageKey: 'site', values: { profile: { text: 'Hello', rows: [] } }, definitionVersions: { profile: 1 }, revision: 1 }] as never })
    await expect(site.plan(manifest, person({ capabilities: ['owner'] }))).rejects.toMatchObject({ code: 'access-denied' })
    await expect(site.plan(manifest, person())).resolves.toMatchObject({ counts: { options: 1 } })
  }, 90_000)

  it('changes a group that other entity types use only for a person who may change it for them', async () => {
    const site = await open(), owner = person()
    const user = { sourceRef: { entityType: 'user', entityId: 'user-1' }, values: { profile: { text: 'Hello', rows: [] } }, definitionVersions: { profile: 1 } }
    await site.run(await site.plan(await manifestOf({ groups: [profile()], entities: [user] as never }), owner, ['user']), owner)
    const changed = await manifestOf({ groups: [profile('Changed')] }), limited = person({ refuseTypes: ['user'] })
    await expect(site.plan(changed, limited)).rejects.toMatchObject({ code: 'access-denied' })
    await expect(site.plan(await manifestOf({ groups: [profile()] }), limited)).resolves.toBeDefined()
    await expect(site.plan(changed, owner)).resolves.toBeDefined()
  }, 90_000)

  it('changes a definition with a long key', async () => {
    const site = await open(), key = 'profile_'.repeat(8)
    for (const title of ['One', 'Two']) {
      const plan = await site.plan(await manifestOf({ groups: [{ ...profile(title), key }] }), person())
      await expect(site.run(plan, person())).resolves.toMatchObject({ state: 'published' })
    }
  }, 90_000)

  it('stores clean HTML in values and versions', async () => {
    const site = await open(), html = '<p>Text</p><script>run()</script>', sourceRef = { entityType: 'content', entityId: 'entry-1' }
    const values = { profile: { text: html, rows: [{ rowId: 'row-1', values: { text: html } }] } }, definitionVersions = { profile: 1 }
    const manifest = await manifestOf({
      groups: [profile()], entities: [{ sourceRef, values, definitionVersions }] as never,
      revisions: [{ sourceRevisionKey: 'version-1', parentRevisionKey: 'parent-1', sourceRef, values, definitionVersions, createdAt: stamp, createdBySourceId: 'writer', sourceVersion: 1 }] as never,
    })
    await site.run(await site.plan(manifest, person()), person())
    const live = await site.query<{ text: string }>(sql`SELECT value_text AS text FROM field_value_nodes WHERE field_key = 'text'`)
    expect(live.map(({ text }) => text)).toEqual(['<p>Text</p>', '<p>Text</p>'])
    const [version] = await site.query<{ values: unknown }>(sql`SELECT "values" AS "values" FROM field_revisions`)
    expect(typeof version!.values === 'string' ? JSON.parse(version!.values) : version!.values)
      .toEqual({ profile: { text: '<p>Text</p>', rows: [{ rowId: 'row-1', values: { text: '<p>Text</p>' } }] } })
  }, 90_000)
})

it('reads flat values from a PostgreSQL client that wraps its rows', async () => {
  const row = { id: 'value-1', entityType: 'content', entityId: 'entry-1', groupId: 'group-1', fieldKey: 'title', ordinal: 0, valueText: 'Title', valueNum: null, valueBool: null, valueDate: null, refType: null, refId: null, refMeta: null, createdAt: stamp, updatedAt: stamp }
  const read = (result: unknown) => readFlatFieldValues({ adapter: 'postgres', execute: async () => result } as never)
  expect(await read({ rows: [row] })).toEqual(await read([row]))
  expect(await read({ rows: [row] })).toHaveLength(1)
})
