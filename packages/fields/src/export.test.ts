import { afterEach, describe, expect, it } from 'vitest'
import { sql, type SQLWrapper } from 'drizzle-orm'
import { Miniflare } from 'miniflare'
import { createD1Client } from '@openprim/db/sqlite/d1'
import { makePgHarness } from './pg-harness.js'
import { fieldsRecursiveEavForwardMigrationSql } from './migrations/recursive-eav.js'
import { fieldsRuntimeMigrationSql } from './revisions.js'
import { canonicalFieldGroupHash, type FieldGroup } from './schema.js'
import { createFieldTypeRegistry, type FieldsAction, type FieldsAuthorization, type FieldsContext } from './types.js'
import type { Actor } from '@openprim/util/actor'
import type { EntityRef } from './model.js'
import { encodeFieldValueNodes, type FieldValueMap } from './values.js'
import { exportFields, exportFieldsD1 } from './index.js'
import { exportOptionsPageBackup } from './export.js'
import type { FieldsReader } from './options.js'
import { parseFieldsImport, type FieldsImportLimits } from './import.js'

const group: FieldGroup = Object.freeze({
  key:'profile', title:'Profile', active:true,
  location:Object.freeze([Object.freeze([{parameter:'entityType',operator:'eq' as const,value:'content'}])]),
  fields:Object.freeze([
    Object.freeze({key:'title',name:'title',label:'Title',type:'text',settings:Object.freeze({maxLength:100})}),
    Object.freeze({key:'secret',name:'secret',label:'Secret',type:'password',settings:Object.freeze({hasherKey:'argon2id'})}),
  ]),
})
const limits:FieldsImportLimits=Object.freeze({maxBytes:1024*1024,maxDefinitions:100,maxEntities:100,maxRevisions:100,maxBlockNodes:1000,maxDepth:24})
let teardown:(()=>Promise<void>)|undefined
afterEach(async()=>{await teardown?.();teardown=undefined})

async function fixture(){const harness=await makePgHarness();teardown=harness.teardown;for(const statement of fieldsRecursiveEavForwardMigrationSql('postgres'))await harness.db.execute(sql.raw(statement));for(const statement of fieldsRuntimeMigrationSql('postgres'))await harness.db.execute(sql.raw(statement));return harness}
function context():FieldsContext{
  const actor:Actor=Object.freeze({userId:'exporter',capabilities:['fields.manage']})
  const authorization:FieldsAuthorization=Object.freeze({
    assert:(_actor:Actor,action:FieldsAction,ref:EntityRef)=>{if(action==='read'&&ref.entityType==='content'&&ref.entityId==='entry-denied')throw new Error('denied')},
    assertDefinitionMigration:()=>({policyVersion:'policy-1'}),
  })
  return Object.freeze({actor,authorization})
}
const fixed = '2026-08-22T00:00:00.000Z'
async function backupFixture(dialect: 'd1' | 'postgres'): Promise<FieldsReader> {
  if (dialect === 'postgres') return (await fixture()).db
  const worker = new Miniflare({ modules: true, d1Databases: ['DB'],
    script: "export default { fetch() { return new Response('ok') } }" })
  teardown = () => worker.dispose()
  const binding = await worker.getD1Database('DB')
  await binding.exec('CREATE TABLE field_values (id TEXT PRIMARY KEY); CREATE TABLE field_groups (id TEXT PRIMARY KEY);')
  const db = createD1Client(binding as never)
  for (const statement of [...fieldsRecursiveEavForwardMigrationSql('d1'), ...fieldsRuntimeMigrationSql('d1')]) {
    await db.execute(sql.raw(statement))
  }
  return db
}
async function insertGroup(db:FieldsReader,definition:FieldGroup,key=definition.key,hostSessionId:string|null=null){const hash=await canonicalFieldGroupHash(definition),now=fixed;await db.execute(sql`INSERT INTO field_group_definitions (key,origin,version,active,current_revision,canonical_hash,definition,host_session_id,created_at,updated_at) VALUES (${key},'db',1,true,1,${hash},${JSON.stringify({...definition,key})},${hostSessionId},${now},${now})`);await db.execute(sql`INSERT INTO field_definition_versions (group_key,revision,canonical_hash,definition,origin,host_session_id,created_at) VALUES (${key},1,${hash},${JSON.stringify({...definition,key})},'db',${hostSessionId},${now})`)}
async function insertNodes(db:Awaited<ReturnType<typeof makePgHarness>>['db']){const ids=new Map<string,string>(),rows=encodeFieldValueNodes(group,{title:'Visible title',secret:{configured:true}},{entityType:'content',entityId:'entry-1',definitionRevision:1,nodeIdForPath:(path)=>{let id=ids.get(path);if(!id){id=crypto.randomUUID();ids.set(path,id)}return id}});for(const row of rows)await db.execute(sql`INSERT INTO field_value_nodes (node_id,entity_type,entity_id,group_key,definition_revision,field_key,path,parent_node_id,row_id,layout_key,node_kind,ordinal,is_null,value_text,value_number,value_boolean,value_date_time,value_ref,value_json,created_at,updated_at) VALUES (${row.nodeId},${row.entityType},${row.entityId},${row.groupKey},${row.definitionRevision},${row.fieldKey},${row.path},${row.parentNodeId},${row.rowId},${row.layoutKey},${row.nodeKind},${row.ordinal},${row.isNull},${row.valueText},${row.valueNumber},${row.valueBoolean},${row.valueDateTime},${row.valueRef},${row.valueJson},NOW(),NOW())`)}

describe('complete Options Page backup projection', () => {
  it.each(['d1', 'postgres'] as const)('preserves visible values, revisions and autosaves and refuses redacted backups on %s', async dialect => {
    const db = await backupFixture(dialect)
    const page = { key: 'site', title: 'Site', readCapability: 'read', writeCapability: 'write', manageCapability: 'fields.manage' }
    await insertGroup(db, group)
    await db.execute(sql`INSERT INTO field_options_definitions (key, origin, canonical_hash, definition, created_at, updated_at)
      VALUES (${page.key}, 'db', ${'0'.repeat(64)}, ${JSON.stringify(page)}, ${fixed}, ${fixed})`)
    const ref = { entityType: 'options', entityId: 'site' }
    const [node] = encodeFieldValueNodes(group, { title: 'Current value' }, { ...ref, definitionRevision: 1, nodeIdForPath: () => crypto.randomUUID() })
    if (!node) throw new Error('backup node fixture is missing')
    await db.execute(sql`INSERT INTO field_value_nodes (node_id, entity_type, entity_id, group_key, definition_revision,
      field_key, path, node_kind, ordinal, is_null, value_text, created_at, updated_at)
      VALUES (${node.nodeId}, ${ref.entityType}, ${ref.entityId}, ${node.groupKey}, ${node.definitionRevision}, ${node.fieldKey},
        ${node.path}, ${node.nodeKind}, ${node.ordinal}, ${node.isNull}, ${node.valueText}, ${fixed}, ${fixed})`)
    const values = { profile: { title: 'Saved value' } }
    const source = 'a'.repeat(64)
    const revisionId = '10000000-0000-4000-8000-000000000001'
    const autosaveId = '10000000-0000-4000-8000-000000000002'
    const hiddenId = '10000000-0000-4000-8000-000000000003'
    await db.execute(sql`INSERT INTO field_revisions (id, entity_type, entity_id, parent_revision_id, parent_autosave_id, kind,
      retention_class, definition_versions, "values", created_at, created_by, source_version, host_session_id) VALUES
      (${revisionId}, 'options', 'site', 'parent-first', NULL, 'revision', NULL, '{"profile":1}', ${JSON.stringify(values)}, ${fixed}, 'exporter', ${source}, NULL),
      (${autosaveId}, 'options', 'site', 'parent-second', 'draft-parent', 'autosave', 'draft', '{"profile":1}', ${JSON.stringify(values)}, ${fixed}, 'exporter', ${source}, NULL),
      (${hiddenId}, 'options', 'site', 'parent-hidden', NULL, 'revision', NULL, '{}', '{}', ${fixed}, 'exporter', ${source}, 'unpublished')`)

    const backup = await exportOptionsPageBackup(db, page.key, context())
    expect(backup).toEqual({ version: 1, optionsDefinitions: [{ key: 'site', definition: page, active: true }],
      values: [{ ref, groupKey: 'profile', definitionRevision: 1, values: { title: 'Current value' } }],
      revisions: [
        { id: revisionId, ref, parentRevisionId: 'parent-first', kind: 'revision', definitionVersions: { profile: 1 }, values,
          createdAt: fixed, createdBy: 'exporter', sourceVersion: source },
        { id: autosaveId, ref, parentRevisionId: 'parent-second', parentAutosaveId: 'draft-parent', kind: 'autosave', retentionClass: 'draft',
          definitionVersions: { profile: 1 }, values, createdAt: fixed, createdBy: 'exporter', sourceVersion: source },
      ],
    })
    const denied: FieldsContext = { ...context(), authorization: {
      assert: () => { throw new Error('denied') }, assertDefinitionMigration: () => ({ policyVersion: 'policy-1' }),
    } }
    await expect(exportOptionsPageBackup({ execute: () => { throw new Error('premature lookup') } }, page.key, denied))
      .rejects.toMatchObject({ code: 'access-denied' })
    await db.execute(sql`UPDATE field_revisions SET "values" = '{"profile":{"secret":{"configured":true}}}' WHERE id = ${autosaveId}`)
    await expect(exportOptionsPageBackup(db, page.key, context())).rejects.toMatchObject({ code: 'backup-invalid' })
  })
})

describe('native fields export',()=>{
  async function insertValues(db: FieldsReader, definition: FieldGroup, values: FieldValueMap, ref: EntityRef,
    cloneFields: FieldGroup['fields'] = []) {
    const ids = new Map<string, string>()
    const nodes = encodeFieldValueNodes(definition, values, {
      ...ref, definitionRevision: 1, cloneResolver: { resolve: () => cloneFields },
      nodeIdForPath(path) {
        const id = ids.get(path) ?? crypto.randomUUID()
        ids.set(path, id)
        return id
      },
    })
    for (const node of nodes) {
      await db.execute(sql`INSERT INTO field_value_nodes (node_id, entity_type, entity_id, group_key, definition_revision,
        field_key, path, parent_node_id, node_kind, ordinal, is_null, value_text, created_at, updated_at)
        VALUES (${node.nodeId}, ${ref.entityType}, ${ref.entityId}, ${node.groupKey}, ${node.definitionRevision},
          ${node.fieldKey}, ${node.path}, ${node.parentNodeId}, ${node.nodeKind}, ${node.ordinal},
          ${node.isNull}, ${node.valueText}, ${fixed}, ${fixed})`)
    }
  }
  async function cloneSourceWithOwnValues(dialect: 'd1' | 'postgres') {
    const db = await backupFixture(dialect)
    const title = group.fields[0]!
    const source: FieldGroup = { ...group, key: 'clone_source', fields: [title] }
    const canonicalHash = await canonicalFieldGroupHash(source)
    const cloned: FieldGroup = { ...group, fields: [{ key: 'copied', name: 'copied', label: 'Copied', type: 'clone',
      settings: { sourceGroupKeys: [`clone_source@sha256:${canonicalHash}`] } }] }
    await insertGroup(db, source)
    await insertGroup(db, cloned)
    const ref = { entityType: 'content', entityId: 'entry-1' }
    await insertValues(db, cloned, { copied: { title: 'Cloned value' } }, ref, source.fields)
    await insertValues(db, source, { title: 'Own value' }, ref)
    return { db, ref, cloned }
  }
  const manifestBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
  const versionIds = (manifest: Awaited<ReturnType<typeof exportFields>>) =>
    manifest.definitions.versions.map(version => `${version.groupKey}@${version.revision}`)

  it.each(['d1', 'postgres'] as const)('lists a clone source version once when the entity also has its own values pinned to it on %s', async dialect => {
    const { db, ref, cloned } = await cloneSourceWithOwnValues(dialect)
    const read = dialect === 'd1' ? exportFieldsD1 : exportFields
    const manifest = await read(db, { groups: ['profile'], entities: [ref] }, context())
    expect(manifest.definitions.groups).toEqual([cloned])
    expect(versionIds(manifest)).toEqual(['clone_source@1', 'profile@1'])
    expect(manifest.entities?.[0]).toMatchObject({
      definitionVersions: { clone_source: 1, profile: 1 },
      values: { clone_source: { title: 'Own value' }, profile: { copied: { title: 'Cloned value' } } },
    })
    await expect(parseFieldsImport(manifestBytes(manifest), limits, createFieldTypeRegistry())).resolves.toMatchObject({ manifest })
  })

  it.each(['d1', 'postgres'] as const)('lists a deleted clone source group version once when entity values keep it on %s', async dialect => {
    const { db, ref, cloned } = await cloneSourceWithOwnValues(dialect)
    await db.execute(sql`DELETE FROM field_group_definitions WHERE key = 'clone_source'`)
    const read = dialect === 'd1' ? exportFieldsD1 : exportFields
    const manifest = await read(db, { entities: [ref] }, context())
    expect(manifest.definitions.groups).toEqual([cloned])
    expect(versionIds(manifest)).toEqual(['clone_source@1', 'profile@1'])
    expect(manifest.entities?.[0]?.values).toEqual({ clone_source: { title: 'Own value' }, profile: { copied: { title: 'Cloned value' } } })
    await expect(parseFieldsImport(manifestBytes(manifest), limits, createFieldTypeRegistry())).resolves.toMatchObject({ manifest })
  })

  it.each(['d1', 'postgres'] as const)('exports a selected clone and its immutable source while redacting nested credentials on %s', async dialect => {
    const db = await backupFixture(dialect)
    const source: FieldGroup = { ...group, key: 'clone_source' }
    const canonicalHash = await canonicalFieldGroupHash(source)
    const cloned: FieldGroup = { ...group, fields: [{ key: 'copied', name: 'copied', label: 'Copied', type: 'clone',
      settings: { sourceGroupKeys: [`clone_source@sha256:${canonicalHash}`] } }] }
    await insertGroup(db, source)
    await insertGroup(db, cloned)
    const ref = { entityType: 'content', entityId: 'entry-1' }
    const ids = new Map<string, string>()
    const nodes = encodeFieldValueNodes(cloned, { copied: { title: 'Cloned value', secret: 'private-test-value' } }, {
      ...ref, definitionRevision: 1, cloneResolver: { resolve: () => source.fields },
      nodeIdForPath(path) {
        const id = ids.get(path) ?? crypto.randomUUID()
        ids.set(path, id)
        return id
      },
    })
    for (const node of nodes) {
      await db.execute(sql`INSERT INTO field_value_nodes (node_id, entity_type, entity_id, group_key, definition_revision,
        field_key, path, parent_node_id, node_kind, ordinal, is_null, value_text, created_at, updated_at)
        VALUES (${node.nodeId}, ${ref.entityType}, ${ref.entityId}, ${node.groupKey}, ${node.definitionRevision},
          ${node.fieldKey}, ${node.path}, ${node.parentNodeId}, ${node.nodeKind}, ${node.ordinal},
          ${node.isNull}, ${node.valueText}, ${fixed}, ${fixed})`)
    }
    const read = dialect === 'd1' ? exportFieldsD1 : exportFields
    const selection = { groups: ['profile'], entities: [ref] }
    const manifest = await read(db, selection, context())
    expect(manifest.definitions.groups).toEqual([cloned])
    expect(manifest.definitions.versions).toEqual(expect.arrayContaining([
      expect.objectContaining({ groupKey: source.key, canonicalHash, definition: source }),
    ]))
    expect(manifest.entities?.[0]?.values).toEqual({ profile: { copied: { title: 'Cloned value' } } })
    expect(manifest.omissions).toEqual([{ sourceRef: ref, fieldPath: ['profile', 'copied', 'secret'], reason: 'sensitive' }])
    expect(JSON.stringify(manifest)).not.toContain('private-test-value')
    const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
    await expect(parseFieldsImport(bytes(manifest), limits, createFieldTypeRegistry())).resolves.toMatchObject({ manifest })
    const prohibited = { ...manifest, entities: [{ sourceRef: ref, definitionVersions: { profile: 1 },
      values: { profile: { copied: { title: 'Cloned value', secret: 'refuse-this-input' } } } }] }
    await expect(parseFieldsImport(bytes(prohibited), limits, createFieldTypeRegistry())).rejects.toMatchObject({ code: 'validation' })

    const denied = { ...context(), authorization: { ...context().authorization as FieldsAuthorization,
      assert(_actor: Actor, action: FieldsAction, target: EntityRef) {
        if (action === 'manageDefinitions' && target.entityId === source.key) throw new Error('denied')
      },
    } }
    await expect(read(db, selection, denied)).rejects.toMatchObject({ code: 'access-denied' })
  })

  it('exports published definitions and values, omits sensitive/inaccessible data, and round-trips through the import parser',async()=>{
    const {db}=await fixture();await insertGroup(db,group);await insertNodes(db)
    await db.execute(sql`INSERT INTO fields_import_journal (import_id,host_session_id,manifest_hash,plan_hash,state,version,next_section,next_offset,payload,created_at,updated_at) VALUES (${crypto.randomUUID()},'hidden-session',${'a'.repeat(64)},${'b'.repeat(64)},'staged',1,NULL,0,${JSON.stringify({plan:{}})},NOW(),NOW())`)
    const hidden={...group,key:'hidden_profile',title:'Hidden Profile'} as FieldGroup;await insertGroup(db,hidden,'hidden_profile','hidden-session')
    const manifest=await exportFields(db,{entities:[{entityType:'content',entityId:'entry-1'},{entityType:'content',entityId:'entry-denied'}]},context())
    expect(manifest.definitions.groups.map((item)=>item.key)).toEqual(['profile'])
    expect(manifest.entities).toEqual([expect.objectContaining({sourceRef:{entityType:'content',entityId:'entry-1'},values:{profile:{title:'Visible title'}}})])
    expect(manifest.omissions).toEqual(expect.arrayContaining([
      {sourceRef:{entityType:'content',entityId:'entry-1'},fieldPath:['profile','secret'],reason:'sensitive'},
      {sourceRef:{entityType:'content',entityId:'entry-denied'},fieldPath:['*'],reason:'unauthorized'},
    ]))
    const registry=createFieldTypeRegistry(),parsed=await parseFieldsImport(new TextEncoder().encode(JSON.stringify(manifest)),limits,registry)
    expect(parsed.manifest.definitions.groups.map((item)=>item.key)).toEqual(['profile'])
    expect(parsed.manifest.entities?.[0]?.values).toEqual({profile:{title:'Visible title'}})
  })

  it('exports recursive D1 values, options, and linked revisions in a bounded number of reads', async () => {
    const worker = new Miniflare({ modules: true,
      script: "export default { fetch() { return new Response('ok') } }", d1Databases: ['DB'] })
    teardown = () => worker.dispose()
    const binding = await worker.getD1Database('DB')
    await binding.exec('CREATE TABLE field_values (id TEXT PRIMARY KEY); CREATE TABLE field_groups (id TEXT PRIMARY KEY);')
    const statements = [...fieldsRecursiveEavForwardMigrationSql('d1'), ...fieldsRuntimeMigrationSql('d1')]
    for (let index = 0; index < statements.length; index += 50) {
      await binding.batch(statements.slice(index, index + 50).map((statement) => binding.prepare(statement)))
    }
    const db = createD1Client(binding as never)
    const child = { key: 'text', name: 'text', label: 'Text', type: 'text', settings: { maxLength: 100 } } as const
    const definition: FieldGroup = { ...group, fields: [
      { key: 'profile', name: 'profile', label: 'Profile', type: 'group', settings: { fields: [child] } },
      { key: 'items', name: 'items', label: 'Items', type: 'repeater', settings: { fields: [child] } },
      { key: 'sections', name: 'sections', label: 'Sections', type: 'flexible', settings: {
        layouts: [{ key: 'section', name: 'section', label: 'Section', fields: [child] }],
      } },
    ] }
    const values: FieldValueMap = {
      profile: { text: 'Profile' },
      items: [{ rowId: 'item-one', values: { text: 'Item' } }],
      sections: [{ rowId: 'section-one', layoutKey: 'section', values: { text: 'Section' } }],
    }
    await insertGroup(db, definition)
    const option = { key: 'site', title: 'Site', readCapability: 'read', writeCapability: 'write', manageCapability: 'manage' }
    await db.execute(sql`INSERT INTO field_options_definitions (key, origin, canonical_hash, definition, created_at, updated_at)
      VALUES ('site', 'db', ${'0'.repeat(64)}, ${JSON.stringify(option)}, ${fixed}, ${fixed})`)
    const source = { entityType: 'content', entityId: 'entry-1' }
    for (const ref of [source, { entityType: 'options', entityId: 'site' }]) {
      const ids = new Map<string, string>()
      const nodes = encodeFieldValueNodes(definition, values, {
        ...ref, definitionRevision: 1,
        nodeIdForPath(path) {
          const id = ids.get(path) ?? crypto.randomUUID()
          ids.set(path, id)
          return id
        },
      })
      for (const row of nodes) {
        await db.execute(sql`INSERT INTO field_value_nodes (node_id, entity_type, entity_id, group_key, definition_revision,
          field_key, path, parent_node_id, row_id, layout_key, node_kind, ordinal, is_null, value_text, created_at, updated_at)
          VALUES (${row.nodeId}, ${row.entityType}, ${row.entityId}, ${row.groupKey}, ${row.definitionRevision},
            ${row.fieldKey}, ${row.path}, ${row.parentNodeId}, ${row.rowId}, ${row.layoutKey}, ${row.nodeKind},
            ${row.ordinal}, ${row.isNull}, ${row.valueText}, ${fixed}, ${fixed})`)
      }
    }
    const document = { version: 1, roots: [] }
    const snapshotVersion = 'e1'.repeat(32)
    await db.execute(sql`INSERT INTO field_revisions (id, entity_type, entity_id, parent_revision_id, kind,
      definition_versions, "values", block_document, created_at, created_by, source_version)
      VALUES ('rev-1', 'content', 'entry-1', 'parent-1', 'revision', '{"profile":1}', ${JSON.stringify({ profile: values })},
        ${JSON.stringify(document)}, ${fixed}, 'exporter', ${snapshotVersion})`)
    await db.execute(sql`INSERT INTO field_block_documents (entity_type, entity_id, version, document, definition_versions,
      parent_revision_id, updated_by, updated_at)
      VALUES ('content', 'entry-1', 1, ${JSON.stringify(document)}, '{}', 'parent-1', 'exporter', ${fixed})`)

    let reads = 0
    const reader = { execute: (query: SQLWrapper) => { reads++; return db.execute(query) } }
    const selection = { entities: [source, { entityType: 'content', entityId: 'entry-denied' },
      ...Array.from({ length: 101 }, (_, index) => ({ entityType: 'content', entityId: `empty-${index}` }))],
      includeRevisions: true, includeOptions: true, includeBlocks: true }
    const manifest = await exportFieldsD1(reader, selection, context())
    expect(reads).toBe(10) // two of them ask whether there are values of an older version
    expect(manifest.entities).toHaveLength(102)
    expect(manifest.entities?.[0]).toMatchObject({ sourceRef: source, values: { profile: values } })
    expect(manifest.revisions).toEqual([expect.objectContaining({ sourceVersion: snapshotVersion,
      parentRevisionKey: 'parent-1', values: { profile: values }, blockDocument: document })])
    expect(manifest.options).toEqual([expect.objectContaining({ pageKey: 'site', values: { profile: values } })])
    expect(manifest.blockDocuments).toEqual([expect.objectContaining({ sourceRef: source, document })])
    expect(manifest.omissions).toContainEqual({
      sourceRef: { entityType: 'content', entityId: 'entry-denied' }, fieldPath: ['*'], reason: 'unauthorized',
    })
    const parsed = await parseFieldsImport(new TextEncoder().encode(JSON.stringify(manifest)),
      { ...limits, maxEntities: 110 }, createFieldTypeRegistry())
    expect(parsed.manifest.revisions?.[0]?.sourceVersion).toBe(snapshotVersion)

    await db.execute(sql`DELETE FROM field_definition_versions WHERE group_key = 'profile'`)
    await expect(exportFieldsD1(db, selection, context())).rejects.toThrow('immutable field definition missing')
  }, 30_000)
})
