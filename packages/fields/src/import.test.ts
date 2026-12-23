import { afterEach, describe, expect, it, vi } from 'vitest'
import { Miniflare } from 'miniflare'
import { sql, type SQLWrapper } from 'drizzle-orm'
import { createD1Client, isD1BatchError, type D1Client } from '@openprim/db/sqlite/d1'
import { makePgHarness } from './pg-harness.js'
import { fieldsMigrationSql, fieldsRecursiveEavForwardMigrationSql } from './migrate.js'
import { fieldsRuntimeMigrationSql } from './revisions.js'
import { canonicalFieldGroupHash, fieldsSchema, type FieldGroup, type FieldsSchema } from './schema.js'
import { exportFields, exportFieldsD1 } from './export.js'
import type { EntityRef } from './model.js'
import type { MediaFieldRef, TermFieldRef } from './values.js'
import { createFieldTypeRegistry, type FieldsAuthorization, type FieldsContext, type FieldsPrincipal } from './types.js'
import { fieldsRequestHash, type CodeFieldsRegistrySnapshot } from './definition-lifecycle.js'
import {
  parseFieldsImport,
  planFieldsImport,
  planFieldsImportD1,
  prepareStartFieldsImportD1,
  prepareResumeFieldsImportD1,
  prepareStagedFieldsImportGuardD1,
  predictPublishedFieldsImportCorpus,
  preparePublishFieldsImportD1,
  prepareRollbackFieldsImportD1,
  estimateRollbackFieldsImportD1,
  planPublishedFieldsImportReverse,
  planPublishedFieldsImportReverseD1,
  prepareReversePublishedFieldsImportD1,
  publishFieldsImport,
  resumeFieldsImport,
  reversePublishedFieldsImport,
  rollbackFieldsImport,
  startFieldsImport,
  type FieldsExportManifest,
  type FieldsImportCommand,
  type FieldsImportJournal,
  type FieldsImportLimits,
  type FieldsImportRemappers,
} from './import.js'

const group: FieldGroup = Object.freeze({
  key: 'profile', title: 'Profile', active: true,
  location: Object.freeze([Object.freeze([{ parameter: 'entityType', operator: 'eq' as const, value: 'content' }])]),
  fields: Object.freeze([Object.freeze({ key: 'title', name: 'title', label: 'Title', type: 'text', settings: Object.freeze({ maxLength: 100 }) })]),
})
const limits: FieldsImportLimits = Object.freeze({ maxBytes: 1024 * 1024, maxDefinitions: 100, maxEntities: 100, maxRevisions: 100, maxBlockNodes: 1000, maxDepth: 24 })
let teardown: (() => Promise<void>) | undefined
afterEach(async()=>{await teardown?.();teardown=undefined})

function context(): FieldsContext {
  const principal: FieldsPrincipal = Object.freeze({ id: 'admin-1', capabilities: new Set(['fields.manage', 'manage', 'write']) })
  const authorization: FieldsAuthorization = Object.freeze({ assert: () => undefined, assertDefinitionMigration: () => ({ policyVersion: 'policy-1' }) })
  return Object.freeze({ principal, authorization })
}
async function fixture(){const harness=await makePgHarness();teardown=harness.teardown;for(const statement of fieldsMigrationSql().split(';').map((item)=>item.trim()).filter(Boolean))await harness.db.execute(sql.raw(statement));for(const statement of fieldsRecursiveEavForwardMigrationSql('postgres'))await harness.db.execute(sql.raw(statement));for(const statement of fieldsRuntimeMigrationSql('postgres'))await harness.db.execute(sql.raw(statement));return harness}
function preparedD1(db:{execute<Row extends Record<string,unknown>>(statement:SQLWrapper):Promise<unknown>}):D1Client<FieldsSchema>{return {execute:<Row extends Record<string,unknown>>(statement:SQLWrapper)=>db.execute<Row>(statement),prepare:(statement:SQLWrapper)=>Object.freeze({_:Object.freeze({result:Object.freeze([])}),statement})} as unknown as D1Client<FieldsSchema>}
function preparedD1JsonText(db:{execute<Row extends Record<string,unknown>>(statement:SQLWrapper):Promise<unknown>}):D1Client<FieldsSchema>{return preparedD1({execute:async(statement)=>{const result=await db.execute(statement);return Array.isArray(result)?result.map((raw)=>{if(!raw||typeof raw!=='object')return raw;const row={...(raw as Record<string,unknown>)};for(const key of ['valueJson','legacySourceIds'])if(row[key]!==null&&row[key]!==undefined&&typeof row[key]!=='string')row[key]=JSON.stringify(row[key]);return row}):result}})}

function firstRow<Row>(value:unknown):Row{const rows=Array.isArray(value)?value:(value as {rows?:unknown})?.rows;if(!Array.isArray(rows)||rows.length===0)throw new Error('expected a database row');return rows[0] as Row}
async function emptyCodeRegistry(): Promise<CodeFieldsRegistrySnapshot> { const version='code-v1',groups=Object.freeze([]),optionsPages=Object.freeze([]),blocks=Object.freeze([]),canonicalHash=await fieldsRequestHash({version,groups,optionsPages,blocks});return Object.freeze({version,canonicalHash,groups,optionsPages,blocks}) }
const remappers: FieldsImportRemappers = Object.freeze({ entity: async (value:EntityRef) => value, user: async (id:string) => id, media: async (value:MediaFieldRef) => value, term: async (value:TermFieldRef) => value, reusableBlock: async (id:string) => id })
function command(operationId:string,plan:{planId:string;manifestHash:string;scope:{tenantKey:string;entityTypes:readonly string[]}},journal?:{version:string;nextSection:string|null;nextOffset:number}):FieldsImportCommand{return Object.freeze({operationId,expectedPlanId:plan.planId,expectedManifestHash:plan.manifestHash,scope:plan.scope,expectedJournalVersion:journal?.version??null,expectedSection:(journal?.nextSection??null) as FieldsImportCommand['expectedSection'],expectedOffset:journal?.nextOffset??null})}
async function manifest():Promise<FieldsExportManifest>{const canonicalHash=await canonicalFieldGroupHash(group);return Object.freeze({version:1,definitions:Object.freeze({groups:Object.freeze([group]),versions:Object.freeze([Object.freeze({groupKey:'profile',revision:1,canonicalHash,definition:group,createdAt:'2026-08-22T00:00:00.000Z',origin:'db' as const})]),optionsPages:Object.freeze([]),blocks:Object.freeze([]),blockVersions:Object.freeze([])}),entities:Object.freeze([Object.freeze({sourceRef:Object.freeze({entityType:'content',entityId:'entry-1'}),values:Object.freeze({profile:Object.freeze({title:'Imported title'})}),definitionVersions:Object.freeze({profile:1})})]),omissions:Object.freeze([])})}

async function d1Fixture() {
  const worker = new Miniflare({
    modules: true, d1Databases: ['DB'],
    script: 'export default { fetch() { return new Response(null) } }',
  })
  teardown = () => worker.dispose()
  const binding = await worker.getD1Database('DB')
  await binding.exec('CREATE TABLE field_values (id TEXT PRIMARY KEY); CREATE TABLE field_groups (id TEXT PRIMARY KEY);')
  const statements = [...fieldsRecursiveEavForwardMigrationSql('d1'), ...fieldsRuntimeMigrationSql('d1')]
  for (let index = 0; index < statements.length; index += 50) {
    await binding.batch(statements.slice(index, index + 50).map((statement) => binding.prepare(statement)))
  }
  return createD1Client<FieldsSchema>(binding)
}

describe.each(['D1', 'PostgreSQL'] as const)('native fields values on %s', (engine) => {
  it('round-trips empty optional leaves and rejects malformed values before staging', async () => {
    const d1 = engine === 'D1' ? await d1Fixture() : undefined
    const pg = d1 ? undefined : (await fixture()).db
    const db = d1 ?? pg!
    const registry = createFieldTypeRegistry()
    const code = await emptyCodeRegistry()
    const auth = context()
    const scope = { tenantKey: 'tenant-1', entityTypes: ['content'] }
    const sourceRef = { entityType: 'content', entityId: 'entry-1' }
    const selection = { entities: [sourceRef], includeOptions: true }
    const original = await manifest()
    const text = { key: 'text', name: 'text', label: 'Text', type: 'text', settings: {} } as const
    const cloneSource: FieldGroup = { ...group, key: 'source', fields: [text, {
      key: 'link', name: 'link', label: 'Link', type: 'entity', settings: { return: 'ref' },
    }] }
    const canonicalHash = await canonicalFieldGroupHash(cloneSource)
    const definition: FieldGroup = {
      ...group,
      fields: [
        { ...text, key: 'required', name: 'required', required: true },
        { key: 'nested', name: 'nested', label: 'Nested', type: 'group', settings: { fields: [
          text,
          { key: 'related', name: 'related', label: 'Related', type: 'relationship', settings: { return: 'ref' } },
        ] } },
        { key: 'items', name: 'items', label: 'Items', type: 'repeater', settings: { fields: [text] } },
        { key: 'sections', name: 'sections', label: 'Sections', type: 'flexible', settings: {
          layouts: [{ key: 'section', name: 'section', label: 'Section', fields: [text] }],
        } },
        { key: 'copied', name: 'copied', label: 'Copied', type: 'clone', settings: {
          sourceFieldKeys: [`source@sha256:${canonicalHash}/text`, `source@sha256:${canonicalHash}/link`], prefixNames: true,
        } },
      ],
    }
    const definitionVersions = { profile: 1 }
    const values = { profile: {
      required: 'Required text',
      nested: { text: null, related: null },
      items: [{ rowId: 'row-1', values: { text: null } }],
      sections: [{ rowId: 'row-2', layoutKey: 'section', values: { text: null } }],
      copied: { copied_text: 'Cloned value', copied_link: { entityType: 'content', id: 'source-dependency' } },
    } }
    const definitions = {
      ...original.definitions,
      groups: [definition],
      versions: [{ ...original.definitions.versions[0]!, definition, canonicalHash: await canonicalFieldGroupHash(definition) },
        { ...original.definitions.versions[0]!, groupKey: cloneSource.key, revision: 7, definition: cloneSource, canonicalHash }],
      optionsPages: [{ key: 'site', title: 'Site', readCapability: 'read', writeCapability: 'write', manageCapability: 'manage' }],
    }
    const retained: FieldGroup = { ...group, key: 'retained_clone', active: false, fields: [definition.fields.at(-1)!] }
    const retainedHash = await canonicalFieldGroupHash(retained)
    await db.execute(sql`INSERT INTO field_definition_versions (group_key, revision, canonical_hash, definition, origin, created_at)
      VALUES (${retained.key}, 1, ${retainedHash}, ${JSON.stringify(retained)}, 'db', '2026-08-22T00:00:00.000Z')`)
    const mappedRef = { entityType: 'content', id: 'destination-dependency' }
    const cloneRemappers: FieldsImportRemappers = { ...remappers,
      entity: async ref => ref.entityId === 'source-dependency' ? { entityType: mappedRef.entityType, entityId: mappedRef.id } : ref }

    async function start(inputValues: Readonly<Record<string, Readonly<Record<string, unknown>>>>) {
      const input = { ...original, definitions, entities: [{ sourceRef, values: inputValues, definitionVersions }],
        options: [{ pageKey: 'site', values, definitionVersions, revision: 1 }] }
      const parsed = await parseFieldsImport(new TextEncoder().encode(JSON.stringify(input)), limits, registry)
      const plan = d1 ? await planFieldsImportD1(d1, scope, parsed, 'replaceMapped', cloneRemappers, registry, code, auth)
        : await planFieldsImport(pg!, scope, parsed, 'replaceMapped', cloneRemappers, registry, code, auth)
      const staging = { hostSessionId: crypto.randomUUID(), visibility: 'hiddenUntilPublish' } as const
      const startCommand = command(`start:${staging.hostSessionId}`, plan)
      if (d1) {
        const contribution = await prepareStartFieldsImportD1(d1, plan, staging, startCommand, registry, code, auth)
        await d1.batch(contribution.items)
        return { plan, journal: contribution.result }
      }
      const journal = await pg!.transaction((tx) => startFieldsImport(tx, plan, staging, startCommand, registry, code, auth))
      return { plan, journal }
    }

    async function resume(plan: Awaited<ReturnType<typeof start>>['plan'], journal: FieldsImportJournal) {
      const next = command(`resume:${journal.importId}:${journal.version}`, plan, journal)
      if (d1) {
        const contribution = await prepareResumeFieldsImportD1(d1, journal.importId, 10, next, registry, code, auth)
        await d1.batch(contribution.items)
        return contribution.result
      }
      return pg!.transaction((tx) => resumeFieldsImport(tx, journal.importId, 10, next, registry, code, auth))
    }

    const invalid = [
      [{ ...values.profile, nested: { text: 42 } }, { name: 'FieldValidationError' }],
      [{ ...values.profile, required: null }, { name: 'FieldValidationError' }],
      [{ ...values.profile, required: undefined }, { code: 'validation', field: 'import.content.entry-1.profile.required' }],
      [{ ...values.profile, nested: null }, { code: 'validation', field: 'import.content.entry-1.profile.nested' }],
      [{ ...values.profile, items: null }, { code: 'validation', field: 'import.content.entry-1.profile.items' }],
      [{ ...values.profile, sections: null }, { code: 'validation', field: 'import.content.entry-1.profile.sections' }],
      [{ ...values.profile, copied: { copied_text: 42 } }, { name: 'FieldValidationError' }],
    ] as const
    for (const [input, error] of invalid) {
      const started = await start({ profile: input })
      let journal = started.journal
      while (journal.nextSection !== 'entities' && journal.state !== 'staged') journal = await resume(started.plan, journal)
      expect(journal.nextSection).toBe('entities')
      await expect(resume(started.plan, journal)).rejects.toMatchObject(error)
      const rows = await db.execute(sql`SELECT COUNT(*) AS count FROM fields_import_staging
        WHERE host_session_id = ${journal.importId} AND section = 'entities'`)
      expect(Number(firstRow<{ count: number }>(rows).count)).toBe(0)
    }

    const started = await start(values)
    expect(started.plan.mappings['grouprev:source@7']).toBe('1')
    let journal = started.journal
    while (journal.state !== 'staged') journal = await resume(started.plan, journal)
    const read = d1 ? exportFieldsD1 : exportFields
    const hidden = await read(db, selection, auth)
    expect(hidden.entities).toEqual([{ sourceRef, values: {}, definitionVersions: {} }])
    expect(hidden.options ?? []).toEqual([])
    const publishCommand = command(`publish:${journal.importId}`, started.plan, journal)
    if (d1) {
      const contribution = await preparePublishFieldsImportD1(d1, journal.importId, publishCommand, registry, code, auth)
      await d1.batch(contribution.items)
      expect(contribution.result.state).toBe('published')
    } else {
      const published = await pg!.transaction((tx) => publishFieldsImport(tx, journal.importId, publishCommand, registry, code, auth))
      expect(published.state).toBe('published')
    }
    const exported = await read(db, selection, auth)
    const mappedValues = { profile: { ...values.profile, copied: { ...values.profile.copied, copied_link: mappedRef } } }
    expect(exported.entities).toEqual([expect.objectContaining({ sourceRef, values: mappedValues })])
    expect(exported.options).toEqual([expect.objectContaining({ pageKey: 'site', values: mappedValues })])
    expect(exported.definitions.groups.map(candidate => candidate.key)).toEqual(['profile'])
    expect(exported.definitions.versions).toContainEqual(expect.objectContaining({ groupKey: 'source', revision: 1, canonicalHash }))
    const planReverse = d1 ? planPublishedFieldsImportReverseD1 : planPublishedFieldsImportReverse
    await expect(planReverse(db, journal.importId, scope, registry, code, auth))
      .rejects.toMatchObject({ code: 'stale-plan', message: 'published reverse would remove a retained clone source' })
  })
})

describe('fields staged import',()=>{
  it('publishes a real recursive Fields corpus within the D1 Worker query allowance', async () => {
    const db = await d1Fixture()
    const registry = createFieldTypeRegistry(), code = await emptyCodeRegistry(), auth = context()
    const original = await manifest(), sourceRef = { entityType: 'content', entityId: 'entry-1' }
    const label = { key: 'label', name: 'label', label: 'Label', type: 'text', settings: {} } as const
    const profile: FieldGroup = { ...group, fields: [group.fields[0]!, {
      key: 'items', name: 'items', label: 'Items', type: 'repeater', settings: { fields: [label] },
    }] }
    const groups = [profile, { ...group, key: 'extra' }, { ...group, key: 'third' }]
    const stamp = '2026-08-22T00:00:00.000Z'
    const versions = await Promise.all([...groups.map(definition => ({ definition, revision: 1 })), { definition: profile, revision: 2 }]
      .map(async ({ definition, revision }) => ({ definition, revision, groupKey: definition.key,
        canonicalHash: await canonicalFieldGroupHash(definition), createdAt: stamp, origin: 'db' as const })))
    const values = { profile: {
      title: 'Visible title', items: Array.from({ length: 12 }, (_, index) => ({ rowId: `row-${index}`, values: { label: `Item ${index}` } })),
    } }
    const transfer: FieldsExportManifest = { ...original, definitions: { ...original.definitions, groups, versions },
      entities: [{ sourceRef, values, definitionVersions: { profile: 1 } }],
      revisions: [1, 2].map(revision => ({ sourceRevisionKey: `fields-revision-${revision}`, parentRevisionKey: `parent-revision-${revision}`,
        sourceRef, values, definitionVersions: { profile: 1 }, createdAt: stamp, createdBySourceId: 'admin-1', sourceVersion: revision })),
    }
    const parsed = await parseFieldsImport(new TextEncoder().encode(JSON.stringify(transfer)), limits, registry)
    const plan = await planFieldsImportD1(db, { tenantKey: 'tenant-1', entityTypes: ['content'] }, parsed, 'replaceMapped', remappers, registry, code, auth)
    const staging = { hostSessionId: crypto.randomUUID(), visibility: 'hiddenUntilPublish' as const }
    const start = await prepareStartFieldsImportD1(db, plan, staging, command('start-recursive-publish', plan), registry, code, auth)
    await db.batch(start.items)
    let journal = start.result
    while (journal.state !== 'staged') {
      const resume = await prepareResumeFieldsImportD1(db, journal.importId, 10,
        command(`resume-recursive-publish:${journal.version}`, plan, journal), registry, code, auth)
      await db.batch(resume.items)
      journal = resume.result
    }
    const unpublished = await exportFieldsD1(db, { entities: [sourceRef] }, auth)
    expect(unpublished.entities).toMatchObject([{ sourceRef, values: {} }])
    let reads = 0
    const measured = { prepare: db.prepare, async execute<Row extends Record<string, unknown>>(query: SQLWrapper) {
      reads++
      return db.execute<Row>(query)
    } }
    const publishCommand = command('publish-recursive-fields', plan, journal)
    const publish = await preparePublishFieldsImportD1(measured, journal.importId, publishCommand, registry, code, auth)
    expect(reads + publish.items.length + 5, `${reads} reads and ${publish.items.length} native mutations`).toBeLessThanOrEqual(50)
    expect(publish.items).toHaveLength(10)
    await expect(db.batch([...publish.items, db.prepare(sql`SELECT json_extract('late host effect failure','$')`)])).rejects.toThrow()
    expect(await exportFieldsD1(db, { entities: [sourceRef] }, auth)).toEqual(unpublished)
    await db.batch(publish.items)
    const visible = await exportFieldsD1(db, { entities: [sourceRef], includeRevisions: true }, auth)
    expect(visible.entities).toMatchObject([{ sourceRef, values }])
    expect(visible.revisions?.map(({ parentRevisionKey }) => parentRevisionKey).sort()).toEqual(['parent-revision-1', 'parent-revision-2'])
    const replay = await preparePublishFieldsImportD1(db, journal.importId, publishCommand, registry, code, auth)
    await db.batch(replay.items)
    expect(replay.result).toEqual(publish.result)

    const before = await db.execute(sql`SELECT path,node_id FROM field_value_nodes ORDER BY path`)
    const amended = { profile: { ...values.profile, title: 'Replacement title' } }
    const replacement = { ...transfer, entities: [{ sourceRef, values: amended, definitionVersions: { profile: 1 } }], revisions: [] }
    const nextParsed = await parseFieldsImport(new TextEncoder().encode(JSON.stringify(replacement)), limits, registry)
    const nextPlan = await planFieldsImportD1(db, plan.scope, nextParsed, 'replaceMapped', remappers, registry, code, auth)
    const nextStart = await prepareStartFieldsImportD1(db, nextPlan, { ...staging, hostSessionId: crypto.randomUUID() },
      command('start-replacement-fields', nextPlan), registry, code, auth)
    await db.batch(nextStart.items)
    let nextJournal = nextStart.result
    while (nextJournal.state !== 'staged') {
      const resume = await prepareResumeFieldsImportD1(db, nextJournal.importId, 10,
        command(`resume-replacement-fields:${nextJournal.version}`, nextPlan, nextJournal), registry, code, auth)
      await db.batch(resume.items)
      nextJournal = resume.result
    }
    expect((await exportFieldsD1(db, { entities: [sourceRef] }, auth)).entities).toMatchObject([{ sourceRef, values }])
    reads = 0
    const replace = await preparePublishFieldsImportD1(measured, nextJournal.importId,
      command('publish-replacement-fields', nextPlan, nextJournal), registry, code, auth)
    expect(reads + replace.items.length + 5).toBeLessThanOrEqual(50)
    await db.execute(sql`INSERT INTO field_value_nodes (node_id, entity_type, entity_id, group_key, definition_revision,
      field_key, path, parent_node_id, node_kind, ordinal, value_text, created_at, updated_at)
      SELECT 'outside-child','outside','other-entry','unrelated',1,'foreign','/f:foreign',node_id,'leaf',50,'Outside scope',${stamp},${stamp}
      FROM field_value_nodes WHERE entity_type='content' AND entity_id='entry-1' AND group_key='profile' AND path='/f:items'`)
    await expect(db.batch(replace.items)).rejects.toThrow()
    expect(await db.execute(sql`SELECT node_id FROM field_value_nodes WHERE node_id='outside-child'`)).toEqual([{ node_id: 'outside-child' }])
    await db.execute(sql`DELETE FROM field_value_nodes WHERE node_id='outside-child'`)
    await db.batch(replace.items)
    const committed = await exportFieldsD1(db, { entities: [sourceRef], includeRevisions: true }, auth)
    expect(committed.entities).toMatchObject([{ sourceRef, values: amended }])
    expect(committed.revisions).toEqual(visible.revisions)
    expect(await db.execute(sql`SELECT path,node_id FROM field_value_nodes ORDER BY path`)).toEqual(before)
  })

  it('rejects a staged prefix that could exceed the D1 rollback evidence bound', async () => {
    const d1 = await d1Fixture()
    const registry = createFieldTypeRegistry()
    const code = await emptyCodeRegistry()
    const auth = context()
    const source = await manifest()
    const definition: FieldGroup = { ...group, fields: [
      { key: 'title', name: 'title', label: 'Title', type: 'text', settings: { maxLength: 800_000 } },
    ] }
    const content = 'x'.repeat(600_000)
    const parsed = await parseFieldsImport(new TextEncoder().encode(JSON.stringify({
      ...source,
      definitions: { ...source.definitions, groups: [definition],
        versions: [{ ...source.definitions.versions[0]!, definition, canonicalHash: await canonicalFieldGroupHash(definition) }] },
      entities: ['first', 'second'].map(entityId => ({
        sourceRef: { entityType: 'content', entityId }, values: { profile: { title: content } }, definitionVersions: { profile: 1 },
      })),
    })), { ...limits, maxBytes: 2_000_000 }, registry)
    const plan = await planFieldsImportD1(d1, { tenantKey: 'tenant-1', entityTypes: ['content'] },
      parsed, 'replaceMapped', remappers, registry, code, auth)
    const sessionId = crypto.randomUUID()
    const started = await prepareStartFieldsImportD1(d1, plan, { hostSessionId: sessionId, visibility: 'hiddenUntilPublish' },
      command('bounded:start', plan), registry, code, auth)
    await d1.batch(started.items)
    const definitions = await prepareResumeFieldsImportD1(d1, sessionId, 2,
      command('bounded:definitions', plan, started.result), registry, code, auth)
    await d1.batch(definitions.items)
    let preparations = 0
    await expect(prepareResumeFieldsImportD1({
      execute: d1.execute,
      prepare: <Row>(statement: SQLWrapper) => { preparations++; return d1.prepare<Row>(statement) },
    }, sessionId, 2, command('bounded:entities', plan, definitions.result), registry, code, auth))
      .rejects.toMatchObject({ code: 'limit', field: 'staging.prefix' })
    expect(preparations).toBe(0)
    expect(await d1.execute(sql`SELECT version, next_section AS section, next_offset AS offset
      FROM fields_import_journal WHERE import_id = ${sessionId}`)).toEqual([{ version: 1, section: 'entities', offset: 0 }])
  })

  it('stages the seven-row linked D1 definition section with one corpus read and checked insert', async () => {
    const d1 = await d1Fixture()
    const registry = createFieldTypeRegistry()
    const code = await emptyCodeRegistry()
    const auth = context()
    const scope = { tenantKey: 'tenant-1', entityTypes: ['content'] }
    const date = '2026-08-22T00:00:00.000Z'
    const old = { ...group, title: 'Original profile' }
    const groups = [group, { ...group, key: 'details' }, { ...group, key: 'links' }]
    const versions = await Promise.all([...groups, old].map(async (definition, index) => ({
      groupKey: definition.key, revision: index === 0 ? 2 : 1,
      canonicalHash: await canonicalFieldGroupHash(definition), definition, createdAt: date, origin: 'db' as const,
    })))
    const source = await manifest()
    const parsed = await parseFieldsImport(new TextEncoder().encode(JSON.stringify({
      ...source, definitions: { ...source.definitions, groups, versions },
      entities: [{ ...source.entities![0]!, definitionVersions: { profile: 2 } }],
    })), limits, registry)
    const retained = versions[3]!
    await d1.execute(sql`INSERT INTO field_group_definitions
      (key,origin,version,active,current_revision,canonical_hash,definition,created_at,updated_at)
      VALUES ('profile','db',1,1,1,${retained.canonicalHash},${JSON.stringify(old)},${date},${date})`)
    await d1.execute(sql`INSERT INTO field_definition_versions
      (group_key,revision,canonical_hash,definition,origin,created_at)
      VALUES ('profile',1,${retained.canonicalHash},${JSON.stringify(old)},'db',${date}),
        ('profile',2,${versions[0]!.canonicalHash},${JSON.stringify(group)},'db',${date})`)
    const plan = await planFieldsImportD1(d1, scope, parsed, 'preserveDestination', remappers, registry, code, auth)
    const sessionId = crypto.randomUUID()
    const started = await prepareStartFieldsImportD1(d1, plan, { hostSessionId: sessionId, visibility: 'hiddenUntilPublish' },
      command('linked:start', plan), registry, code, auth)
    await d1.batch(started.items)
    const input = command('linked:resume:definitions', plan, started.result)
    let reads = 0
    const contribution = await prepareResumeFieldsImportD1({
      execute: async <Row extends Record<string, unknown>>(statement: SQLWrapper) => {
        reads++
        return d1.execute<Row>(statement)
      },
      prepare: d1.prepare,
    }, sessionId, 100, input, registry, code, auth)
    expect(reads).toBe(4)
    expect(contribution.items).toHaveLength(8)
    expect(contribution.result.nextSection).toBe('entities')

    await d1.execute(sql`UPDATE field_group_definitions SET active = 0 WHERE key = 'profile'`)
    await expect(d1.batch(contribution.items)).rejects.toSatisfy(isD1BatchError)
    await d1.execute(sql`UPDATE field_group_definitions SET active = 1 WHERE key = 'profile'`)
    await d1.execute(sql`CREATE TRIGGER omit_staged_definition BEFORE INSERT ON fields_import_staging
      WHEN NEW.ordinal = 4 BEGIN SELECT RAISE(IGNORE); END`)
    await expect(d1.batch(contribution.items)).rejects.toSatisfy(isD1BatchError)
    const rolledBack = await d1.execute(sql`SELECT version, state,
      (SELECT COUNT(*) FROM fields_import_staging WHERE host_session_id = ${sessionId}) AS staged,
      (SELECT COUNT(*) FROM fields_operation_receipts WHERE operation_id = ${input.operationId}) AS receipts
      FROM fields_import_journal WHERE import_id = ${sessionId}`)
    expect(rolledBack).toEqual([{ version: 0, state: 'planned', staged: 0, receipts: 0 }])
    await d1.execute(sql`DROP TRIGGER omit_staged_definition`)
    await d1.batch(contribution.items)
    const rows = await d1.execute<{ ordinal: number; payload: string }>(sql`SELECT ordinal, payload
      FROM fields_import_staging WHERE host_session_id = ${sessionId} ORDER BY ordinal`)
    expect(rows.map(row => row.ordinal)).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(rows.map(row => JSON.parse(row.payload))).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'groupCurrent', before: expect.objectContaining({ key: 'profile', createdAt: date, updatedAt: date }) }),
      expect.objectContaining({ kind: 'groupVersion', before: expect.objectContaining({ groupKey: 'profile', revision: 1, createdAt: date }) }),
    ]))
    const replay = await prepareResumeFieldsImportD1(d1, sessionId, 100, input, registry, code, auth)
    await d1.batch(replay.items)
    expect(replay.result).toEqual(contribution.result)
  })

  it('pins the authorized parent-revision mapping in the portable plan', async () => {
    const { db } = await fixture()
    const registry = createFieldTypeRegistry()
    const code = await emptyCodeRegistry()
    const original = await manifest()
    const sourceRef = { entityType: 'content', entityId: 'entry-1' }
    const input = { ...original, revisions: [{
      sourceRevisionKey: 'fields-source', parentRevisionKey: 'content-source', sourceRef,
      definitionVersions: { profile: 1 }, values: { profile: { title: 'Previous' } },
      createdAt: '2026-08-22T00:00:00.000Z', createdBySourceId: 'admin-1', sourceVersion: 'a'.repeat(64),
    }] }
    const parsed = await parseFieldsImport(new TextEncoder().encode(JSON.stringify(input)), limits, registry)
    const scope = { tenantKey: 'tenant-1', entityTypes: ['content'] }
    const preserved = await planFieldsImport(db, scope, parsed, 'replaceMapped', remappers, registry, code, context())
    expect(preserved.manifest.revisions?.[0]?.parentRevisionKey).toBe('content-source')
    const mapped = await planFieldsImport(db, scope, parsed, 'replaceMapped', {
      ...remappers,
      parentRevision: async (parent, ref) => {
        expect(parent).toBe('content-source')
        expect(ref).toEqual(sourceRef)
        return 'content-destination'
      },
    }, registry, code, context())
    expect(mapped.manifest.revisions?.[0]?.parentRevisionKey).toBe('content-destination')
    expect(mapped.manifestHash).toBe(preserved.manifestHash)
    expect(mapped.planId).not.toBe(preserved.planId)
    const unavailable = await planFieldsImport(db, scope, parsed, 'replaceMapped', {
      ...remappers, parentRevision: async () => null,
    }, registry, code, context())
    expect(unavailable.conflicts).toEqual([{ section: 'revisions', sourceKey: 'fields-source', kind: 'missingDependency' }])
    expect(unavailable.manifest.revisions).toBeUndefined()
  })

  it('accepts the exact executable D1 scope boundary and rejects the next entity type',async()=>{
    const {db}=await fixture(),registry=createFieldTypeRegistry(),code=await emptyCodeRegistry(),parsed=await parseFieldsImport(new TextEncoder().encode(JSON.stringify(await manifest())),limits,registry)
    const accepted=Object.freeze({tenantKey:'tenant-1',entityTypes:Object.freeze(['content',...Array.from({length:23},(_,index)=>`type-${index}`)])})
    await expect(planFieldsImport(db,accepted,parsed,'replaceMapped',remappers,registry,code,context())).resolves.toMatchObject({scope:{tenantKey:accepted.tenantKey,entityTypes:[...accepted.entityTypes].sort()}})
    const rejected=Object.freeze({tenantKey:'tenant-1',entityTypes:Object.freeze(['content',...Array.from({length:24},(_,index)=>`type-${index}`)])})
    await expect(planFieldsImport(db,rejected,parsed,'replaceMapped',remappers,registry,code,context())).resolves.toMatchObject({scope:{entityTypes:[...rejected.entityTypes].sort()}})
    await expect(planFieldsImportD1(preparedD1(db),rejected,parsed,'replaceMapped',remappers,registry,code,context())).rejects.toMatchObject({code:'limit',field:'scope.entityTypes'})
  })

  it('rejects an over-limit scope at every native D1 continuation before authorization or database access',async()=>{
    const registry=createFieldTypeRegistry(),code=await emptyCodeRegistry(),parsed=await parseFieldsImport(new TextEncoder().encode(JSON.stringify(await manifest())),limits,registry),rejected=Object.freeze({tenantKey:'tenant-1',entityTypes:Object.freeze(['content',...Array.from({length:24},(_,index)=>`type-${index}`)])}),execute=vi.fn(),prepare=vi.fn(),db={execute,prepare} as never
    const plan={planId:'plan',manifestHash:parsed.manifestHash,registryVersion:registry.version,codeRegistryVersion:code.version,codeRegistryHash:code.canonicalHash,valueCorpusVersion:'corpus',authorizationPolicyVersion:'policy-1',scope:rejected,requiredAuthority:[],mappings:{},counts:{definitions:0,entities:0,revisions:0,options:0,blockDocuments:0},conflicts:[],omissions:[],manifest:parsed.manifest,policy:'replaceMapped'} as const
    const continuation=command('scope:continuation',plan,{version:'1',nextSection:null,nextOffset:0}),reversePlan={reversePlanId:'reverse',importId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',originalPlanId:plan.planId,manifestHash:plan.manifestHash,publishedValueCorpusVersion:'published',beforeImageHash:'before',counts:plan.counts,scope:rejected,requiredAuthority:[],authorizationPolicyVersion:'policy-1'} as const,reverseCommand={...continuation,expectedReversePlanId:reversePlan.reversePlanId,expectedPublishedValueCorpusVersion:reversePlan.publishedValueCorpusVersion}
    const calls=[
      ()=>prepareStartFieldsImportD1(db,plan,{hostSessionId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',visibility:'hiddenUntilPublish'},command('scope:start',plan),registry,code,context()),
      ()=>prepareStagedFieldsImportGuardD1(db,reversePlan.importId,continuation,registry,code,context()),
      ()=>prepareResumeFieldsImportD1(db,reversePlan.importId,1,continuation,registry,code,context()),
      ()=>preparePublishFieldsImportD1(db,reversePlan.importId,continuation,registry,code,context()),
      ()=>prepareRollbackFieldsImportD1(db,reversePlan.importId,continuation,registry,code,context()),
      ()=>planPublishedFieldsImportReverseD1(db,reversePlan.importId,rejected,registry,code,context()),
      ()=>prepareReversePublishedFieldsImportD1(db,reversePlan,reverseCommand,registry,code,context()),
    ]
    for(const call of calls)await expect(call()).rejects.toMatchObject({code:'limit',field:'scope.entityTypes'})
    expect(execute).not.toHaveBeenCalled();expect(prepare).not.toHaveBeenCalled()
  })

  it('prepares one bounded projection for a large D1 staging section',async()=>{
    const {db}=await fixture(),registry=createFieldTypeRegistry(),code=await emptyCodeRegistry(),base=await manifest(),entity=base.entities![0]!,large={...base,entities:Object.freeze(Array.from({length:448},(_,index)=>Object.freeze({...entity,sourceRef:Object.freeze({entityType:'content',entityId:`entry-${index}`})})))} as FieldsExportManifest,parsed=await parseFieldsImport(new TextEncoder().encode(JSON.stringify(large)),{...limits,maxEntities:600},registry),scope=Object.freeze({tenantKey:'tenant-1',entityTypes:Object.freeze(['content'])}),plan=await planFieldsImport(db,scope,parsed,'replaceMapped',remappers,registry,code,context()),staging=Object.freeze({hostSessionId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbc0',visibility:'hiddenUntilPublish' as const})
    let journal=await db.transaction((tx)=>startFieldsImport(tx,plan,staging,command('d1:resume-budget:start',plan),registry,code,context()))
    let advance=0
    while(journal.nextSection!=='entities'){journal=await db.transaction((tx)=>resumeFieldsImport(tx,journal.importId,500,command(`d1:resume-budget:advance:${advance++}`,plan,journal),registry,code,context()))}
    const accepted=await prepareResumeFieldsImportD1(preparedD1(db),journal.importId,447,command('d1:resume-budget:447',plan,journal),registry,code,context())
    expect(accepted.items).toHaveLength(8)
    const complete = await prepareResumeFieldsImportD1(preparedD1(db),journal.importId,448,command('d1:resume-budget:448',plan,journal),registry,code,context())
    expect(complete.items).toHaveLength(8)
    expect(complete.result.state).toBe('staged')
  },30_000)

  it('prepares an atomic D1 start without interpreting an uncommitted result or writing partial state',async()=>{
    const {db}=await fixture(),registry=createFieldTypeRegistry(),code=await emptyCodeRegistry(),parsed=await parseFieldsImport(new TextEncoder().encode(JSON.stringify(await manifest())),limits,registry),scope=Object.freeze({tenantKey:'tenant-1',entityTypes:Object.freeze(['content'])}),plan=await planFieldsImport(db,scope,parsed,'replaceMapped',remappers,registry,code,context())
    const staging=Object.freeze({hostSessionId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb5',visibility:'hiddenUntilPublish' as const}),startCommand=command('d1:start',plan)
    const contribution=await prepareStartFieldsImportD1(preparedD1(db),plan,staging,startCommand,registry,code,context())
    expect(contribution.items).toHaveLength(6)
    expect(contribution.result).toMatchObject({importId:staging.hostSessionId,version:'0',state:'planned',nextSection:'definitions',nextOffset:0})
    expect(firstRow<{count:number}>(await db.execute(sql`SELECT COUNT(*)::int AS count FROM fields_import_journal`))).toMatchObject({count:0})
    expect(firstRow<{count:number}>(await db.execute(sql`SELECT COUNT(*)::int AS count FROM fields_operation_receipts WHERE operation_id='d1:start'`))).toMatchObject({count:0})
    const committed=await db.transaction((tx)=>startFieldsImport(tx,plan,staging,startCommand,registry,code,context()))
    const replay=await prepareStartFieldsImportD1(preparedD1(db),plan,staging,startCommand,registry,code,context())
    expect(replay.items).toHaveLength(1)
    expect(replay.result).toEqual(committed)
    await expect(prepareStartFieldsImportD1(preparedD1(db),plan,{...staging,hostSessionId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb6'},startCommand,registry,code,context())).rejects.toMatchObject({code:'operation-conflict'})
    expect(firstRow<{count:number}>(await db.execute(sql`SELECT COUNT(*)::int AS count FROM fields_import_journal`))).toMatchObject({count:1})
  })

  it('guards committed import replay with exact receipt and retained journal evidence without consulting later corpus',async()=>{
    const {db}=await fixture(),registry=createFieldTypeRegistry(),code=await emptyCodeRegistry(),parsed=await parseFieldsImport(new TextEncoder().encode(JSON.stringify(await manifest())),limits,registry),scope=Object.freeze({tenantKey:'tenant-1',entityTypes:Object.freeze(['content'])}),plan=await planFieldsImport(db,scope,parsed,'replaceMapped',remappers,registry,code,context())
    const staging=Object.freeze({hostSessionId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbba2',visibility:'hiddenUntilPublish' as const}),startCommand=command('d1:exact-replay:start',plan),committed=await db.transaction((tx)=>startFieldsImport(tx,plan,staging,startCommand,registry,code,context())),storedReceipt=firstRow<{requestHash:string}>(await db.execute(sql`SELECT request_hash AS "requestHash" FROM fields_operation_receipts WHERE operation_id=${startCommand.operationId}`))
    const mf=new Miniflare({modules:true,script:`export default { fetch() { return new Response('ok') } }`,d1Databases:{DB:'00000000-0000-4000-8000-0000000000a2'}})
    try{
      const binding=await mf.getD1Database('DB') as unknown as {exec(query:string):Promise<unknown>;prepare(query:string):{bind(...values:unknown[]):{run():Promise<unknown>};run():Promise<unknown>};batch(items:readonly unknown[]):Promise<unknown>}
      await binding.exec(`CREATE TABLE fields_operation_receipts (operation_id TEXT PRIMARY KEY,kind TEXT NOT NULL,principal_scope TEXT NOT NULL,request_hash TEXT NOT NULL,result TEXT NOT NULL,created_at TEXT NOT NULL); CREATE TABLE fields_import_journal (import_id TEXT PRIMARY KEY,host_session_id TEXT NOT NULL,manifest_hash TEXT NOT NULL,plan_hash TEXT NOT NULL,state TEXT NOT NULL,version INTEGER NOT NULL,next_section TEXT,next_offset INTEGER,high_water_mark TEXT,payload TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL); CREATE TABLE later_corpus (value TEXT NOT NULL);`)
      const now='2026-08-23T00:00:00.000Z',resultBytes=JSON.stringify(committed),payloadBytes=JSON.stringify({plan})
      await binding.prepare(`INSERT INTO fields_operation_receipts (operation_id,kind,principal_scope,request_hash,result,created_at) VALUES (?,?,?,?,?,?)`).bind(startCommand.operationId,'fields:import-start','principal:admin-1',storedReceipt.requestHash,resultBytes,now).run()
      await binding.prepare(`INSERT INTO fields_import_journal (import_id,host_session_id,manifest_hash,plan_hash,state,version,next_section,next_offset,high_water_mark,payload,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(committed.importId,committed.staging.hostSessionId,committed.manifestHash,committed.planId,committed.state,Number(committed.version),committed.nextSection,committed.nextOffset,null,payloadBytes,now,now).run()
      const d1=createD1Client(binding as never,{schema:fieldsSchema}) as D1Client<FieldsSchema>
      const corpusIndependent=await prepareStartFieldsImportD1(d1,plan,staging,startCommand,registry,code,context())
      await binding.prepare(`INSERT INTO later_corpus (value) VALUES (?)`).bind('changed after commit').run()
      await expect(d1.batch(corpusIndependent.items)).resolves.toBeDefined()

      const receiptRace=await prepareStartFieldsImportD1(d1,plan,staging,startCommand,registry,code,context())
      await binding.prepare(`UPDATE fields_operation_receipts SET result=result || ' ' WHERE operation_id=?`).bind(startCommand.operationId).run()
      await expect(d1.batch(receiptRace.items)).rejects.toThrow()
      await binding.prepare(`UPDATE fields_operation_receipts SET result=? WHERE operation_id=?`).bind(resultBytes,startCommand.operationId).run()

      const journalRace=await prepareStartFieldsImportD1(d1,plan,staging,startCommand,registry,code,context())
      await binding.prepare(`UPDATE fields_import_journal SET payload=payload || ' ' WHERE import_id=?`).bind(committed.importId).run()
      await expect(d1.batch(journalRace.items)).rejects.toThrow()
      await binding.prepare(`UPDATE fields_import_journal SET payload=?,plan_hash='drifted' WHERE import_id=?`).bind(payloadBytes,committed.importId).run()
      await expect(prepareStartFieldsImportD1(d1,plan,staging,startCommand,registry,code,context())).rejects.toMatchObject({code:'integrity'})
    }finally{await mf.dispose()}
  })

  it('prepares resume staging atomically without exposing its optimistic result before commit',async()=>{
    const {db}=await fixture(),registry=createFieldTypeRegistry(),code=await emptyCodeRegistry(),parsed=await parseFieldsImport(new TextEncoder().encode(JSON.stringify(await manifest())),limits,registry),scope=Object.freeze({tenantKey:'tenant-1',entityTypes:Object.freeze(['content'])}),plan=await planFieldsImport(db,scope,parsed,'replaceMapped',remappers,registry,code,context())
    const journal=await db.transaction((tx)=>startFieldsImport(tx,plan,{hostSessionId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb7',visibility:'hiddenUntilPublish'},command('d1:resume:start',plan),registry,code,context()))
    const resumeCommand=command('d1:resume',plan,journal),contribution=await prepareResumeFieldsImportD1(preparedD1(db),journal.importId,1,resumeCommand,registry,code,context())
    expect(contribution.items.length).toBeGreaterThanOrEqual(8)
    expect(contribution.result).toMatchObject({importId:journal.importId,version:'1',state:'applying',nextSection:'definitions',nextOffset:1})
    expect(firstRow<{count:number}>(await db.execute(sql`SELECT COUNT(*)::int AS count FROM fields_import_staging WHERE host_session_id=${journal.importId}`))).toMatchObject({count:0})
    expect(firstRow<{count:number}>(await db.execute(sql`SELECT COUNT(*)::int AS count FROM fields_operation_receipts WHERE operation_id='d1:resume'`))).toMatchObject({count:0})
    const persisted=firstRow<{version:number;nextOffset:number}>(await db.execute(sql`SELECT version,next_offset AS "nextOffset" FROM fields_import_journal WHERE import_id=${journal.importId}`))
    expect(persisted).toMatchObject({version:0,nextOffset:0})
    await expect(prepareResumeFieldsImportD1(preparedD1(db),journal.importId,1,{...resumeCommand,expectedOffset:1},registry,code,context())).rejects.toMatchObject({code:'stale-journal'})
    expect(firstRow<{count:number}>(await db.execute(sql`SELECT COUNT(*)::int AS count FROM fields_import_staging WHERE host_session_id=${journal.importId}`))).toMatchObject({count:0})
  })

  it('prepares a deterministic read-only staged guard and rejects stale retained evidence',async()=>{
    const {db}=await fixture(),registry=createFieldTypeRegistry(),code=await emptyCodeRegistry(),parsed=await parseFieldsImport(new TextEncoder().encode(JSON.stringify(await manifest())),limits,registry),scope=Object.freeze({tenantKey:'tenant-1',entityTypes:Object.freeze(['content'])}),plan=await planFieldsImport(db,scope,parsed,'replaceMapped',remappers,registry,code,context())
    let journal=await db.transaction((tx)=>startFieldsImport(tx,plan,{hostSessionId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbba0',visibility:'hiddenUntilPublish'},command('d1:guard:start',plan),registry,code,context()))
    while(journal.state!=='staged')journal=await db.transaction((tx)=>resumeFieldsImport(tx,journal.importId,500,command(`d1:guard:resume:${journal.version}`,plan,journal),registry,code,context()))
    const guardCommand=command('d1:guard',plan,journal),beforeReceipts=firstRow<{count:number}>(await db.execute(sql`SELECT COUNT(*)::int AS count FROM fields_operation_receipts`))!.count
    const first=await prepareStagedFieldsImportGuardD1(preparedD1(db),journal.importId,guardCommand,registry,code,context()),replay=await prepareStagedFieldsImportGuardD1(preparedD1(db),journal.importId,guardCommand,registry,code,context())
    expect(first.items).toHaveLength(1)
    expect(first.result).toEqual(journal)
    expect(replay.result).toEqual(first.result)
    expect(firstRow<{count:number}>(await db.execute(sql`SELECT COUNT(*)::int AS count FROM fields_operation_receipts`))).toMatchObject({count:beforeReceipts})
    expect(firstRow<{state:string;version:number}>(await db.execute(sql`SELECT state,version FROM fields_import_journal WHERE import_id=${journal.importId}`))).toMatchObject({state:'staged',version:Number(journal.version)})

    await db.execute(sql`UPDATE fields_import_journal SET version=version+1 WHERE import_id=${journal.importId}`)
    await expect(prepareStagedFieldsImportGuardD1(preparedD1(db),journal.importId,guardCommand,registry,code,context())).rejects.toMatchObject({code:'stale-journal'})
    const denied=Object.freeze({...context(),authorization:Object.freeze({assert:()=>{throw new Error('must not inspect journal')},assertDefinitionMigration:()=>{throw new Error('must not inspect journal')}})})
    await expect(prepareStagedFieldsImportGuardD1(preparedD1(db),'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbba1',guardCommand,registry,code,denied)).rejects.toMatchObject({code:'access-denied'})
  })

  it('predicts callback publication and prepares D1 publication without exposing partial success',async()=>{
    const {db}=await fixture(),registry=createFieldTypeRegistry(),code=await emptyCodeRegistry(),parsed=await parseFieldsImport(new TextEncoder().encode(JSON.stringify(await manifest())),limits,registry),scope=Object.freeze({tenantKey:'tenant-1',entityTypes:Object.freeze(['content'])})
    await db.execute(sql`INSERT INTO field_value_nodes (node_id,entity_type,entity_id,group_key,definition_revision,field_key,path,parent_node_id,row_id,layout_key,node_kind,ordinal,is_null,value_text,host_session_id,created_at,updated_at) VALUES (${crypto.randomUUID()},'content','entry-1','profile',1,'title','title',NULL,NULL,NULL,'leaf',0,false,'Legacy title',NULL,'2026-08-22T00:00:00.000Z','2026-08-22T00:00:00.000Z')`)
    const plan=await planFieldsImport(db,scope,parsed,'replaceMapped',remappers,registry,code,context())
    let journal=await db.transaction((tx)=>startFieldsImport(tx,plan,{hostSessionId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb8',visibility:'hiddenUntilPublish'},command('d1:publish:start',plan),registry,code,context()))
    while(journal.state!=='staged')journal=await db.transaction((tx)=>resumeFieldsImport(tx,journal.importId,500,command(`d1:publish:resume:${journal.version}`,plan,journal),registry,code,context()))
    const d1=preparedD1JsonText(db),predicted=await predictPublishedFieldsImportCorpus(d1,journal),publishCommand=command('d1:publish',plan,journal),contribution=await preparePublishFieldsImportD1(d1,journal.importId,publishCommand,registry,code,context())
    expect(contribution.items.length).toBeGreaterThan(8)
    expect(contribution.result).toMatchObject({state:'published',version:String(Number(journal.version)+1)})
    expect(firstRow<{count:number}>(await db.execute(sql`SELECT COUNT(*)::int AS count FROM field_group_definitions`))).toMatchObject({count:0})
    expect(firstRow<{state:string;highWaterMark:string|null}>(await db.execute(sql`SELECT state,high_water_mark AS "highWaterMark" FROM fields_import_journal WHERE import_id=${journal.importId}`))).toMatchObject({state:'staged',highWaterMark:null})
    const published=await db.transaction((tx)=>publishFieldsImport(tx,journal.importId,publishCommand,registry,code,context())),stored=firstRow<{highWaterMark:string}>(await db.execute(sql`SELECT high_water_mark AS "highWaterMark" FROM fields_import_journal WHERE import_id=${journal.importId}`))
    expect(published).toEqual(contribution.result)
    expect(stored?.highWaterMark).toBe(predicted)
    const replay=await preparePublishFieldsImportD1(preparedD1(db),journal.importId,publishCommand,registry,code,context())
    expect(replay.items).toHaveLength(1)
    expect(replay.result).toEqual(published)
  })

  it('prepares staged rollback atomically and exposes its result only after the host batch commits',async()=>{
    const {db}=await fixture(),registry=createFieldTypeRegistry(),code=await emptyCodeRegistry(),parsed=await parseFieldsImport(new TextEncoder().encode(JSON.stringify(await manifest())),limits,registry),scope=Object.freeze({tenantKey:'tenant-1',entityTypes:Object.freeze(['content'])}),plan=await planFieldsImport(db,scope,parsed,'replaceMapped',remappers,registry,code,context())
    let journal=await db.transaction((tx)=>startFieldsImport(tx,plan,{hostSessionId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb9',visibility:'hiddenUntilPublish'},command('d1:rollback:start',plan),registry,code,context()))
    journal=await db.transaction((tx)=>resumeFieldsImport(tx,journal.importId,1,command('d1:rollback:resume',plan,journal),registry,code,context()))
    const rollbackCommand=command('d1:rollback',plan,journal),d1=preparedD1(db),contribution=await prepareRollbackFieldsImportD1(d1,journal.importId,rollbackCommand,registry,code,context())
    const estimate=await estimateRollbackFieldsImportD1(d1,journal.importId,journal,rollbackCommand,registry,code,context())
    expect(estimate).toMatchObject({preflightQueries:5,contributionItems:contribution.items.length})
    expect(estimate.coordinateHash).toMatch(/^[0-9a-f]{64}$/)
    await expect(estimateRollbackFieldsImportD1(d1,journal.importId,{...journal,nextOffset:journal.nextOffset+1},rollbackCommand,registry,code,context())).rejects.toMatchObject({code:'operation-conflict'})
    expect(firstRow<{state:string;version:number}>(await db.execute(sql`SELECT state,version FROM fields_import_journal WHERE import_id=${journal.importId}`))).toMatchObject({state:'applying',version:Number(journal.version)})
    expect(contribution.items).toHaveLength(8)
    expect(contribution.result).toMatchObject({importId:journal.importId,version:String(Number(journal.version)+1),state:'rolledBack',nextSection:null,nextOffset:0})
    expect(firstRow<{state:string;version:number}>(await db.execute(sql`SELECT state,version FROM fields_import_journal WHERE import_id=${journal.importId}`))).toMatchObject({state:'applying',version:Number(journal.version)})
    expect(firstRow<{count:number}>(await db.execute(sql`SELECT COUNT(*)::int AS count FROM fields_import_staging WHERE host_session_id=${journal.importId}`))).toMatchObject({count:1})
    expect(firstRow<{count:number}>(await db.execute(sql`SELECT COUNT(*)::int AS count FROM fields_operation_receipts WHERE operation_id='d1:rollback'`))).toMatchObject({count:0})
    await expect(prepareRollbackFieldsImportD1(preparedD1(db),journal.importId,{...rollbackCommand,expectedOffset:journal.nextOffset+1},registry,code,context())).rejects.toMatchObject({code:'stale-journal'})
    expect(firstRow<{state:string}>(await db.execute(sql`SELECT state FROM fields_import_journal WHERE import_id=${journal.importId}`))).toMatchObject({state:'applying'})
    const committed=await db.transaction((tx)=>rollbackFieldsImport(tx,journal.importId,rollbackCommand,registry,code,context()))
    expect(committed).toEqual(contribution.result)
    expect(firstRow<{count:number}>(await db.execute(sql`SELECT COUNT(*)::int AS count FROM fields_import_staging WHERE host_session_id=${journal.importId}`))).toMatchObject({count:0})
    const replay=await prepareRollbackFieldsImportD1(preparedD1(db),journal.importId,rollbackCommand,registry,code,context())
    expect(replay.items).toHaveLength(1)
    expect(replay.result).toEqual(committed)
  })

  it('keeps staged rows hidden, publishes exactly, replays, and reverses to the original corpus',async()=>{
    const {db}=await fixture(),registry=createFieldTypeRegistry(),code=await emptyCodeRegistry(),source=await manifest()
    const parsed=await parseFieldsImport(new TextEncoder().encode(JSON.stringify(source)),limits,registry)
    const scope=Object.freeze({tenantKey:'tenant-1',entityTypes:Object.freeze(['content'])})
    const plan=await planFieldsImport(db,scope,parsed,'replaceMapped',remappers,registry,code,context())
    let journal=await db.transaction((tx)=>startFieldsImport(tx,plan,{hostSessionId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',visibility:'hiddenUntilPublish'},command('import:start',plan),registry,code,context()))
    expect(journal.importId).toBe('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1')
    expect((await db.transaction((tx)=>tx.execute<{count:number}>(sql`SELECT COUNT(*)::int AS count FROM field_group_definitions`)))[0]).toMatchObject({count:0})

    journal=await db.transaction((tx)=>resumeFieldsImport(tx,journal.importId,10,command('import:resume:definitions',plan,journal),registry,code,context()))
    expect(journal).toMatchObject({state:'applying',nextSection:'entities',nextOffset:0})
    expect((await db.transaction((tx)=>tx.execute<{count:number}>(sql`SELECT COUNT(*)::int AS count FROM field_group_definitions`)))[0]).toMatchObject({count:0})
    journal=await db.transaction((tx)=>resumeFieldsImport(tx,journal.importId,10,command('import:resume:entities',plan,journal),registry,code,context()))
    expect(journal).toMatchObject({state:'staged',nextSection:null,nextOffset:0})
    expect((await db.transaction((tx)=>tx.execute<{count:number}>(sql`SELECT COUNT(*)::int AS count FROM field_value_nodes`)))[0]).toMatchObject({count:0})

    const publishCommand=command('import:publish',plan,journal)
    const published=await db.transaction((tx)=>publishFieldsImport(tx,journal.importId,publishCommand,registry,code,context()))
    const replay=await db.transaction((tx)=>publishFieldsImport(tx,journal.importId,publishCommand,registry,code,context()))
    expect(replay).toEqual(published)
    expect(published.state).toBe('published')
    expect((await db.transaction((tx)=>tx.execute<{origin:string;currentRevision:number;hostSessionId:string|null}>(sql`SELECT origin,current_revision AS "currentRevision",host_session_id AS "hostSessionId" FROM field_group_definitions WHERE key='profile'`)))[0]).toMatchObject({origin:'import',currentRevision:1,hostSessionId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1'})
    expect((await db.transaction((tx)=>tx.execute<{valueText:string|null;definitionRevision:number;hostSessionId:string|null}>(sql`SELECT value_text AS "valueText",definition_revision AS "definitionRevision",host_session_id AS "hostSessionId" FROM field_value_nodes WHERE entity_type='content' AND entity_id='entry-1'`)))[0]).toMatchObject({valueText:'Imported title',definitionRevision:1,hostSessionId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1'})

    const reversePlan=await db.transaction((tx)=>planPublishedFieldsImportReverse(tx,journal.importId,scope,registry,code,context()))
    const reverseCommand={...command('import:reverse',plan,published),expectedReversePlanId:reversePlan.reversePlanId,expectedPublishedValueCorpusVersion:reversePlan.publishedValueCorpusVersion}
    const preparedReverse=await prepareReversePublishedFieldsImportD1(preparedD1(db),reversePlan,reverseCommand,registry,code,context())
    expect(preparedReverse.items.length).toBeGreaterThan(8)
    expect(preparedReverse.result).toMatchObject({state:'reversed',version:String(Number(published.version)+1)})
    expect(firstRow<{state:string;version:number}>(await db.execute(sql`SELECT state,version FROM fields_import_journal WHERE import_id=${journal.importId}`))).toMatchObject({state:'published',version:Number(published.version)})
    expect(firstRow<{count:number}>(await db.execute(sql`SELECT COUNT(*)::int AS count FROM field_value_nodes WHERE entity_type='content' AND entity_id='entry-1'`))).toMatchObject({count:1})
    const reversed=await db.transaction((tx)=>reversePublishedFieldsImport(tx,reversePlan,reverseCommand,registry,code,context()))
    expect(reversed).toEqual(preparedReverse.result)
    expect(reversed.state).toBe('reversed')
    expect((await db.transaction((tx)=>tx.execute<{count:number}>(sql`SELECT COUNT(*)::int AS count FROM field_group_definitions`)))[0]).toMatchObject({count:0})
    expect((await db.transaction((tx)=>tx.execute<{count:number}>(sql`SELECT COUNT(*)::int AS count FROM field_definition_versions`)))[0]).toMatchObject({count:0})
    expect((await db.transaction((tx)=>tx.execute<{count:number}>(sql`SELECT COUNT(*)::int AS count FROM field_value_nodes`)))[0]).toMatchObject({count:0})
    const reverseReplay=await prepareReversePublishedFieldsImportD1(preparedD1(db),reversePlan,reverseCommand,registry,code,context())
    expect(reverseReplay.items).toHaveLength(1)
    expect(reverseReplay.result).toEqual(reversed)
    await db.execute(sql`UPDATE fields_import_journal SET plan_hash='drifted' WHERE import_id=${journal.importId}`)
    await expect(prepareReversePublishedFieldsImportD1(preparedD1(db),reversePlan,reverseCommand,registry,code,context())).rejects.toMatchObject({code:'integrity'})
  })

  it('rejects reuse of a shared host session under a different start operation with a typed conflict',async()=>{const {db}=await fixture(),registry=createFieldTypeRegistry(),code=await emptyCodeRegistry(),parsed=await parseFieldsImport(new TextEncoder().encode(JSON.stringify(await manifest())),limits,registry),scope=Object.freeze({tenantKey:'tenant-1',entityTypes:Object.freeze(['content'])}),plan=await planFieldsImport(db,scope,parsed,'replaceMapped',remappers,registry,code,context()),staging=Object.freeze({hostSessionId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb4',visibility:'hiddenUntilPublish' as const});const first=await db.transaction((tx)=>startFieldsImport(tx,plan,staging,command('duplicate:start:first',plan),registry,code,context()));expect(first.importId).toBe(staging.hostSessionId);await expect(db.transaction((tx)=>startFieldsImport(tx,plan,staging,command('duplicate:start:second',plan),registry,code,context()))).rejects.toMatchObject({code:'operation-conflict'});expect((await db.transaction((tx)=>tx.execute<{count:number}>(sql`SELECT COUNT(*)::int AS count FROM fields_import_journal WHERE import_id=${staging.hostSessionId}`)))[0]).toMatchObject({count:1})})

  it('rolls back staged bytes without exposing canonical state',async()=>{
    const {db}=await fixture(),registry=createFieldTypeRegistry(),code=await emptyCodeRegistry(),parsed=await parseFieldsImport(new TextEncoder().encode(JSON.stringify(await manifest())),limits,registry),scope=Object.freeze({tenantKey:'tenant-1',entityTypes:Object.freeze(['content'])}),plan=await planFieldsImport(db,scope,parsed,'replaceMapped',remappers,registry,code,context())
    let journal=await db.transaction((tx)=>startFieldsImport(tx,plan,{hostSessionId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2',visibility:'hiddenUntilPublish'},command('rollback:start',plan),registry,code,context()))
    journal=await db.transaction((tx)=>resumeFieldsImport(tx,journal.importId,1,command('rollback:resume',plan,journal),registry,code,context()))
    const rolled=await db.transaction((tx)=>rollbackFieldsImport(tx,journal.importId,command('rollback:apply',plan,journal),registry,code,context()))
    expect(rolled.state).toBe('rolledBack')
    expect((await db.transaction((tx)=>tx.execute<{count:number}>(sql`SELECT COUNT(*)::int AS count FROM fields_import_staging`)))[0]).toMatchObject({count:0})
    expect((await db.transaction((tx)=>tx.execute<{count:number}>(sql`SELECT COUNT(*)::int AS count FROM field_group_definitions`)))[0]).toMatchObject({count:0})
  })


  it('rejects a new start when options values drift after planning',async()=>{
    const {db}=await fixture(),registry=createFieldTypeRegistry(),code=await emptyCodeRegistry(),parsed=await parseFieldsImport(new TextEncoder().encode(JSON.stringify(await manifest())),limits,registry),scope=Object.freeze({tenantKey:'tenant-1',entityTypes:Object.freeze(['content'])}),plan=await planFieldsImport(db,scope,parsed,'replaceMapped',remappers,registry,code,context())
    await db.execute(sql`INSERT INTO field_value_nodes (node_id,entity_type,entity_id,group_key,definition_revision,field_key,path,node_kind,ordinal,is_null,value_text,created_at,updated_at) VALUES (${crypto.randomUUID()},'options','site','unrelated',1,'headline','/f:headline','leaf',0,false,'Changed after plan',NOW(),NOW())`)
    await expect(db.transaction((tx)=>startFieldsImport(tx,plan,{hostSessionId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3',visibility:'hiddenUntilPublish'},command('stale-options:start',plan),registry,code,context()))).rejects.toMatchObject({code:'stale-plan'})
    expect((await db.transaction((tx)=>tx.execute<{count:number}>(sql`SELECT COUNT(*)::int AS count FROM fields_import_journal`)))[0]).toMatchObject({count:0})
  })

  it('rejects password payload bytes at the parser boundary',async()=>{
    const registry=createFieldTypeRegistry(),source=await manifest(),passwordGroup={...group,fields:[{key:'secret',name:'secret',label:'Secret',type:'password',settings:{hasherKey:'argon'}}]},canonicalHash=await canonicalFieldGroupHash(passwordGroup as FieldGroup)
    const hostile={...source,definitions:{...source.definitions,groups:[passwordGroup],versions:[{groupKey:'profile',revision:1,canonicalHash,definition:passwordGroup,createdAt:'2026-08-22T00:00:00.000Z',origin:'db'}]},entities:[{sourceRef:{entityType:'content',entityId:'entry-1'},values:{profile:{secret:'plaintext'}},definitionVersions:{profile:1}}]}
    await expect(parseFieldsImport(new TextEncoder().encode(JSON.stringify(hostile)),limits,registry)).rejects.toMatchObject({code:'validation'})
  })
})
