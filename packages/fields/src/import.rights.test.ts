import { sql, type SQLWrapper } from 'drizzle-orm'
import { Miniflare } from 'miniflare'
import { afterEach, describe, expect, it } from 'vitest'
import { createD1Client } from '@openprim/db/sqlite/d1'
import type { FieldBlockDefinition } from './blocks.js'
import { fieldsRequestHash, type CodeFieldsRegistrySnapshot } from './definition-lifecycle.js'
import {
  parseFieldsImport,
  planFieldsImport,
  planFieldsImportD1,
  planPublishedFieldsImportReverse,
  planPublishedFieldsImportReverseD1,
  preparePublishFieldsImportD1,
  prepareResumeFieldsImportD1,
  prepareReversePublishedFieldsImportD1,
  prepareStartFieldsImportD1,
  publishFieldsImport,
  resumeFieldsImport,
  reversePublishedFieldsImport,
  startFieldsImport,
  type FieldsExportManifest,
  type FieldsImportCommand,
  type FieldsImportJournal,
  type FieldsImportPlan,
  type FieldsImportRemappers,
  type FieldsPublishedReversePlan,
} from './import.js'
import { fieldsRecursiveEavForwardMigrationSql } from './migrations/recursive-eav.js'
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
    actor: { userId: 'importer', capabilities: capabilities },
    authorization: {
      assert: (_actor: unknown, action: FieldsAction, ref: { entityType: string; entityId: string }) => { if (refuse(action, ref)) throw new Error('not allowed') },
      assertDefinitionMigration: (_actor: unknown, types: readonly string[]) => {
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
  planUndo(done: Done, context: FieldsContext): Promise<FieldsPublishedReversePlan>
  undo(done: Done, undoPlan: FieldsPublishedReversePlan, context: FieldsContext): Promise<FieldsImportJournal>
}
interface Done { plan: FieldsImportPlan; journal: FieldsImportJournal }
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
const undoCommand = ({ plan, journal }: Done, undoPlan: FieldsPublishedReversePlan) => ({
  ...command(plan, journal), expectedReversePlanId: undoPlan.reversePlanId, expectedPublishedValueCorpusVersion: undoPlan.publishedValueCorpusVersion,
})
const staging = () => ({ hostSessionId: crypto.randomUUID(), visibility: 'hiddenUntilPublish' as const })

async function postgres(): Promise<Site> {
  const { db, teardown } = await makePgHarness()
  cleanups.push(teardown)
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
    planUndo: ({ plan, journal }, context) => db.transaction((tx) => planPublishedFieldsImportReverse(tx, journal.importId, plan.scope, registry, snapshot, context)),
    undo: (done, undoPlan, context) => db.transaction((tx) => reversePublishedFieldsImport(tx, undoPlan, undoCommand(done, undoPlan), registry, snapshot, context)),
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
    planUndo: ({ plan, journal }, context) => planPublishedFieldsImportReverseD1(db, journal.importId, plan.scope, registry, snapshot, context),
    undo: async (done, undoPlan, context) => commit(await prepareReversePublishedFieldsImportD1(db, undoPlan, undoCommand(done, undoPlan), registry, snapshot, context)),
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
async function manifestOf(parts: { groups?: FieldGroup[]; pages?: ReturnType<typeof page>[]; blocks?: FieldBlockDefinition[] } & Partial<Pick<FieldsExportManifest, 'entities' | 'revisions' | 'options'>>): Promise<FieldsExportManifest> {
  const { groups = [], pages = [], blocks = [], ...rest } = parts
  const versions = await Promise.all(groups.map(async (group) => ({ groupKey: group.key, revision: 1, canonicalHash: await canonicalFieldGroupHash(group), definition: group, createdAt: stamp, origin: 'db' as const })))
  const blockVersions = await Promise.all(blocks.map(async (block) => ({ blockKey: block.key, revision: 1, canonicalHash: await fieldsRequestHash(block), definition: block, createdAt: stamp, origin: 'db' as const })))
  return { version: 1, definitions: { groups, versions, optionsPages: pages, blocks, blockVersions }, omissions: [], ...rest } as FieldsExportManifest
}
async function importAs(site: Site, manifest: FieldsExportManifest, context: FieldsContext, types?: string[]): Promise<Done> {
  const plan = await site.plan(manifest, context, types)
  return { plan, journal: await site.run(plan, context) }
}
async function expectNoUndo(site: Site, done: Done, undoPlan: FieldsPublishedReversePlan, context: FieldsContext) {
  await expect(site.planUndo(done, context)).rejects.toMatchObject({ code: 'access-denied' })
  await expect(site.undo(done, undoPlan, context)).rejects.toMatchObject({ code: 'access-denied' })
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

  it('undoes an import only for a person who may manage each definition', async () => {
    const site = await open(), owner = person()
    const done = await importAs(site, await manifestOf({ groups: [profile()], pages: [page('Site')], blocks: [{ key: 'hero', title: 'Hero', fieldGroupKeys: ['profile'] }] }), owner)
    const undoPlan = await site.planUndo(done, owner)
    for (const entityType of ['fields-group-definition', 'fields-block-definition', 'fields-options-definition']) {
      await expectNoUndo(site, done, undoPlan, person({ refuse: (action, ref) => action === 'manageDefinitions' && ref.entityType === entityType }))
    }
    const stored = () => site.query<{ key: string }>(sql`SELECT key FROM field_group_definitions UNION ALL SELECT key FROM field_block_definitions UNION ALL SELECT key FROM field_options_definitions`)
    expect((await stored()).map(({ key }) => key).sort()).toEqual(['hero', 'profile', 'site'])
    await expect(site.undo(done, undoPlan, owner)).resolves.toMatchObject({ state: 'reversed' })
    expect(await stored()).toHaveLength(0)
  }, 90_000)

  it('puts back an options page and its values only for a person who may manage the page and write its values', async () => {
    const site = await open(), owner = person()
    const siteWith = (title: string, text: string) => manifestOf({ groups: [profile()], pages: [page(title)], options: [{ pageKey: 'site', values: { profile: { text, rows: [] } }, definitionVersions: { profile: 1 }, revision: 1 }] as never })
    await importAs(site, await siteWith('Before', 'Old'), owner)
    const done = await importAs(site, await siteWith('After', 'New'), owner), undoPlan = await site.planUndo(done, owner)
    await expectNoUndo(site, done, undoPlan, person({ capabilities: ['write'] }))
    await expectNoUndo(site, done, undoPlan, person({ capabilities: ['owner'] }))
    const text = () => site.query<{ text: string }>(sql`SELECT value_text AS text FROM field_value_nodes WHERE field_key = 'text'`)
    expect(await text()).toEqual([{ text: 'New' }])
    await expect(site.undo(done, undoPlan, owner)).resolves.toMatchObject({ state: 'reversed' })
    expect(await text()).toEqual([{ text: 'Old' }])
    const [row] = await site.query<{ definition: unknown }>(sql`SELECT definition FROM field_options_definitions WHERE key = 'site'`)
    expect(typeof row!.definition === 'string' ? JSON.parse(row!.definition) : row!.definition).toMatchObject({ title: 'Before' })
  }, 90_000)

  it('puts back a group that other entity types use only for a person who may change it for them', async () => {
    const site = await open(), owner = person()
    const user = { sourceRef: { entityType: 'user', entityId: 'user-1' }, values: { profile: { text: 'Hello', rows: [] } }, definitionVersions: { profile: 1 } }
    await importAs(site, await manifestOf({ groups: [profile()], entities: [user] as never }), owner, ['user'])
    const done = await importAs(site, await manifestOf({ groups: [profile('Changed')] }), owner), undoPlan = await site.planUndo(done, owner)
    await expectNoUndo(site, done, undoPlan, person({ refuseTypes: ['user'] }))
    await expect(site.undo(done, undoPlan, owner)).resolves.toMatchObject({ state: 'reversed' })
  }, 90_000)

  it('takes back values with filled rows, and puts back the ones from before', async () => {
    const site = await open(), owner = person(), sourceRef = { entityType: 'content', entityId: 'entry-1' }
    const withRows = (...texts: string[]) => manifestOf({ groups: [profile()], entities: [{ sourceRef, definitionVersions: { profile: 1 },
      values: { profile: { text: texts[0]!, rows: texts.map((text, index) => ({ rowId: `row-${index}`, values: { text } })) } } }] as never })
    const stored = async () => (await site.query<{ text: string }>(sql`SELECT value_text AS text FROM field_value_nodes WHERE value_text IS NOT NULL AND path LIKE '%row%' ORDER BY value_text`)).map(({ text }) => text)
    const everything = () => site.query(sql`SELECT * FROM field_value_nodes ORDER BY node_id`)
    // Twelve, because the path of row-10 comes before that of row-2.
    const letters = [...'lkjihgfedcba'], first = await importAs(site, await withRows(...letters), owner), before = await everything()
    const second = await importAs(site, await withRows('x', 'y', 'z'), owner)
    expect(await stored()).toEqual(['x', 'y', 'z'])
    await expect(site.undo(second, await site.planUndo(second, owner), owner)).resolves.toMatchObject({ state: 'reversed' })
    expect(await everything()).toEqual(before)
    expect(await stored()).toEqual([...letters].sort())
    await expect(site.undo(first, await site.planUndo(first, owner), owner)).resolves.toMatchObject({ state: 'reversed' })
    expect(await site.query(sql`SELECT node_id FROM field_value_nodes`)).toHaveLength(0)
  }, 90_000)

  it('stays when something of another type was saved with a version from it', async () => {
    const site = await open(), owner = person(), hero = { key: 'hero', title: 'Hero', fieldGroupKeys: ['profile'] }
    const done = await importAs(site, await manifestOf({ groups: [profile()], blocks: [hero] }), owner), undoPlan = await site.planUndo(done, owner)
    const id = crypto.randomUUID(), pins = JSON.stringify({ 'block:hero': 1, 'group:profile': 1 })
    const document = JSON.stringify({ version: 1, roots: [{ kind: 'inline', id: 'b1', type: 'hero', blockDefinitionRevision: 1, fieldGroups: [{ groupKey: 'profile', definitionRevision: 1, values: {} }] }] })
    const revision = (versions: string, blocks: string | null) => sql`INSERT INTO field_revisions (id, entity_type, entity_id, parent_revision_id, kind, definition_versions, "values", block_document, created_at, created_by, source_version)
      VALUES (${id}, 'user', 'user-1', 'parent', 'revision', ${versions}, '{}', ${blocks}, ${stamp}, 'someone', 'v1')`
    for (const [table, save] of [
      ['field_value_nodes', sql`INSERT INTO field_value_nodes (node_id, entity_type, entity_id, group_key, definition_revision, field_key, path, node_kind, ordinal, is_null, value_text, created_at, updated_at)
        VALUES (${id}, 'user', 'user-1', 'profile', 1, 'text', '/f:text', 'leaf', 0, false, 'Hello', ${stamp}, ${stamp})`],
      ['field_block_documents', sql`INSERT INTO field_block_documents (entity_type, entity_id, version, document, definition_versions, parent_revision_id, updated_by, updated_at)
        VALUES ('user', 'user-1', 1, ${document}, ${pins}, 'parent', 'someone', ${stamp})`],
      ['field_block_documents', sql`INSERT INTO field_block_documents (entity_type, entity_id, version, document, definition_versions, parent_revision_id, updated_by, updated_at)
        VALUES ('user', 'user-1', 1, ${document}, ${JSON.stringify({ 'block:hero': 2, 'group:profile': 2 })}, 'parent', 'someone', ${stamp})`], // it also has a newer one
      ['field_reusable_blocks', sql`INSERT INTO field_reusable_blocks (id, version, document, definition_versions, updated_by, updated_at) VALUES ('shared', 1, ${document}, ${pins}, 'someone', ${stamp})`],
      ['field_revisions', revision('{"profile":1}', null)],
      ['field_revisions', revision('{}', document)],
    ] as const) {
      await site.query(save)
      await expect(site.planUndo(done, owner), table).rejects.toMatchObject({ code: 'stale-plan' })
      await expect(site.undo(done, undoPlan, owner), table).rejects.toMatchObject({ code: 'stale-plan' })
      await site.query(sql`DELETE FROM ${sql.identifier(table)} WHERE ${table === 'field_reusable_blocks' ? sql`id = 'shared'` : sql`entity_type = 'user'`}`)
    }
    await site.query(revision('{"profile":2,"other":1}', null)) // not from this import
    await expect(site.undo(done, undoPlan, owner)).resolves.toMatchObject({ state: 'reversed' })
  }, 120_000)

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
