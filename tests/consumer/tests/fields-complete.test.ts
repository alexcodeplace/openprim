import { sql } from 'drizzle-orm'
import { Miniflare } from 'miniflare'
import { describe, expect, it } from 'vitest'
import {
  canonicalFieldGroupHash,
  createFieldTypeRegistry,
  decodeFieldValueNodes,
  defineFieldGroup,
  encodeFieldValueNodes,
  generateFieldsHeadlessSchema,
  fieldsMigrationSql,
  isFieldsImportError,
  parseFieldsImport,
  planFieldsImport,
  planPublishedFieldsImportReverse,
  preparePublishFieldsImportD1,
  prepareResumeFieldsImportD1,
  prepareReversePublishedFieldsImportD1,
  prepareRollbackFieldsImportD1,
  prepareStartFieldsImportD1,
  prepareCaptureFieldsRevisionD1,
  canonicalFieldsMigrationHash,
  validateFieldValue,
  type FieldGroup,
  type CodeFieldsRegistrySnapshot,
  type EntityRef,
  type FieldsImportCommand,
  type FieldsImportJournal,
  type FieldsImportRemappers,
  type FieldsReader,
  type FieldsSchema,
  type MediaFieldRef,
  type TermFieldRef,
} from '@openprim/fields'
import {
  defineContentStatus,
  defineContentType,
  prepareContentRevisionD1,
  type ContentEntry,
  type ContentPrincipal,
  type ContentStatusDefinition,
  type ContentTypeDefinition,
  type ResolvedContentStatus,
  type ResolvedContentType,
} from '@openprim/content'
import { createD1Client, isD1BatchError, type D1BatchItem } from '@openprim/db/sqlite/d1'

const group: FieldGroup = {
  key: 'profile',
  title: 'Profile',
  active: true,
  location: [[{ parameter: 'entityType', operator: 'eq', value: 'content' }]],
  fields: [
    { key: 'headline', name: 'headline', label: 'Headline', type: 'text', required: true, settings: { maxLength: 80 } },
  ],
}

describe('fields complete public consumer acceptance', () => {
  it('drives registry validation and the recursive value codec through the public barrel only', async () => {
    const registry = createFieldTypeRegistry()
    const code = defineFieldGroup(group)
    expect(code.origin).toBe('code')
    expect(await canonicalFieldGroupHash(group)).toMatch(/^[0-9a-f]{64}$/)

    const definition = code.fields[0]!
    const value = await validateFieldValue(definition, 'Consumer headline', registry)
    expect(value).toBe('Consumer headline')

    const nodes = encodeFieldValueNodes(code, { headline: value }, {
      entityType: 'content',
      entityId: '11111111-1111-4111-8111-111111111111',
      definitionRevision: 1,
      nodeIdForPath: (path) => `node:${path}`,
    })
    expect(nodes).toHaveLength(1)
    expect(nodes[0]?.path).toBe('/f:headline')
    expect(decodeFieldValueNodes(code, nodes, { definitionRevision: 1 })).toEqual({ headline: 'Consumer headline' })
  })

  it('generates a deterministic headless schema without implementation imports', async () => {
    const db = { execute: async () => [] } as unknown as FieldsReader
    const first = await generateFieldsHeadlessSchema(db)
    const second = await generateFieldsHeadlessSchema(db)
    expect(first).toEqual(second)
    expect(first.version).toMatch(/^[0-9a-f]{64}$/)
    expect(first.groups).toEqual([])
    expect(first.optionsPages).toEqual([])
    expect(first.blocks).toEqual([])
  })

  it('rejects credential-bearing native import bytes through the public parser', async () => {
    const malicious = new TextEncoder().encode(JSON.stringify({
      version: 1,
      generatedAt: '2026-08-23T00:00:00.000Z',
      registryVersion: 'registry-v1',
      groups: [],
      optionsPages: [],
      blocks: [],
      values: [],
      revisions: [],
      blockDocuments: [],
      passwordCredential: 'must-not-cross-the-seam',
    }))
    try {
      await parseFieldsImport(malicious, {
        maxBytes: 100_000,
        maxDefinitions: 100,
        maxEntities: 100,
        maxRevisions: 100,
        maxBlockNodes: 100,
        maxDepth: 12,
      }, createFieldTypeRegistry())
      throw new Error('expected malicious bundle to reject')
    } catch (error) {
      expect(isFieldsImportError(error)).toBe(true)
      expect(error).toMatchObject({ code: 'validation' })
    }
  })
})


function d1ContentLabels() {
  return {
    name:'Books',singularName:'Book',menuName:'Books',nameAdminBar:'Book',addNew:'Add',addNewItem:'Add Book',editItem:'Edit Book',newItem:'New Book',
    viewItem:'View Book',viewItems:'View Books',searchItems:'Search Books',notFound:'Not found',notFoundInTrash:'Not found in trash',parentItemColon:'Parent:',allItems:'All Books',
    archives:'Archives',attributes:'Attributes',insertIntoItem:'Insert',uploadedToThisItem:'Uploaded',featuredImage:'Featured',setFeaturedImage:'Set featured',removeFeaturedImage:'Remove featured',useFeaturedImage:'Use featured',
    filterItemsList:'Filter',filterByDate:'Date',itemsListNavigation:'Navigation',itemsList:'List',itemPublished:'Published',itemPublishedPrivately:'Private',itemRevertedToDraft:'Draft',itemScheduled:'Scheduled',itemUpdated:'Updated',itemLink:'Link',itemLinkDescription:'Link description',
  } as const
}
function d1ContentType(): ContentTypeDefinition {
  const capability='content.all'
  return {
    key:'book',labels:d1ContentLabels(),public:true,hierarchical:false,excludeFromSearch:false,publiclyQueryable:true,showUi:true,showInMenu:true,showInNavMenus:true,showInAdminBar:true,
    capabilities:{manageType:capability,migrateAll:capability,manageTerms:capability,create:capability,read:capability,readPrivate:capability,readProtected:capability,editOwn:capability,editOthers:capability,editPrivate:capability,editPublished:capability,publish:capability,deleteOwn:capability,deleteOthers:capability,deletePrivate:capability,deletePublished:capability},
    supports:['title','editor','revisions'],taxonomies:[],hasArchive:false,rewrite:false,queryVariable:false,canExport:true,deleteWithAuthor:false,rest:false,defaultTemplateKey:'book-default',statusKeys:['draft'],active:true,
  }
}
function d1DraftStatus(): ContentStatusDefinition {
  return {key:'draft',label:'Draft',published:false,internal:false,excludeFromSearch:true,publiclyQueryable:false,showInAdminAll:true,showInAdminStatusFilter:true,dateLabel:'lastModified',transitionInput:'none'}
}

async function createCompositeD1Fixture() {
  const miniflare=new Miniflare({modules:true,script:`export default { fetch(){ return new Response('ok') } }`,d1Databases:{DB:'00000000-0000-4000-8000-000000000045'}})
  const binding=await miniflare.getD1Database('DB')
  await binding.exec(`
    CREATE TABLE content_type_definitions (key TEXT PRIMARY KEY,origin TEXT NOT NULL,version INTEGER NOT NULL,active INTEGER NOT NULL,current_revision INTEGER NOT NULL,canonical_hash TEXT NOT NULL,definition TEXT NOT NULL,shadowed_db_version INTEGER,created_at TEXT,updated_at TEXT);
    CREATE TABLE content_status_definitions (key TEXT PRIMARY KEY,origin TEXT NOT NULL,version INTEGER NOT NULL,active INTEGER NOT NULL,current_revision INTEGER NOT NULL,canonical_hash TEXT NOT NULL,definition TEXT NOT NULL,shadowed_db_version INTEGER,created_at TEXT,updated_at TEXT);
    CREATE TABLE content_entries (id TEXT PRIMARY KEY,slug TEXT NOT NULL,type TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,status TEXT NOT NULL,visibility TEXT NOT NULL,published_at TEXT,author TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,parent_id TEXT,menu_order INTEGER NOT NULL,template_key TEXT,excerpt TEXT NOT NULL,featured_media TEXT,comment_status TEXT NOT NULL,ping_status TEXT NOT NULL,sticky INTEGER NOT NULL,format TEXT,deleted_at TEXT,last_edited_by TEXT NOT NULL,type_definition_revision INTEGER NOT NULL,status_definition_revision INTEGER NOT NULL);
    CREATE TABLE content_password_credentials (entry_id TEXT PRIMARY KEY,credential_version TEXT NOT NULL,credential TEXT NOT NULL,created_at TEXT,updated_at TEXT);
    CREATE TABLE content_terms (id TEXT PRIMARY KEY,taxonomy TEXT NOT NULL,slug TEXT NOT NULL,name TEXT NOT NULL,parent_id TEXT,depth INTEGER NOT NULL,created_at TEXT);
    CREATE TABLE content_entry_terms (entry_id TEXT NOT NULL,term_id TEXT NOT NULL,PRIMARY KEY(entry_id,term_id));
    CREATE TABLE content_revisions (seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,entry_id TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,slug TEXT NOT NULL,type TEXT NOT NULL,term_ids TEXT NOT NULL,snapshot TEXT,editor TEXT NOT NULL,created_at TEXT NOT NULL);
    CREATE TABLE field_values (id TEXT PRIMARY KEY,entity_type TEXT NOT NULL,entity_id TEXT NOT NULL,group_id TEXT NOT NULL,field_key TEXT NOT NULL,ordinal INTEGER NOT NULL,value_text TEXT,value_num REAL,value_bool INTEGER,value_date TEXT,ref_type TEXT,ref_id TEXT,ref_meta TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
    CREATE TABLE field_groups (id TEXT PRIMARY KEY,key TEXT NOT NULL,definition TEXT,created_at TEXT,updated_at TEXT);
    CREATE TABLE host_effects (id TEXT PRIMARY KEY);
  `)
  for (const statement of fieldsMigrationSql('d1')) await binding.prepare(statement).run()
  const typeDefinition=defineContentType(d1ContentType()),statusDefinition=defineContentStatus(d1DraftStatus()),entryId='11111111-1111-4111-8111-111111111111',termId='22222222-2222-4222-8222-222222222222',now='2026-08-23T06:00:00.000Z'
  const type:ResolvedContentType=Object.freeze({...typeDefinition,origin:'code',version:1,revision:1,canonicalHash:'a'.repeat(64)})
  const status:ResolvedContentStatus=Object.freeze({...statusDefinition,origin:'code',version:1,revision:1,active:true,canonicalHash:'b'.repeat(64)})
  await binding.prepare(`INSERT INTO content_type_definitions (key,origin,version,active,current_revision,canonical_hash,definition,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)`).bind(type.key,'code',1,1,1,type.canonicalHash,JSON.stringify(typeDefinition),now,now).run()
  await binding.prepare(`INSERT INTO content_status_definitions (key,origin,version,active,current_revision,canonical_hash,definition,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)`).bind(status.key,'code',1,1,1,status.canonicalHash,JSON.stringify(statusDefinition),now,now).run()
  await binding.prepare(`INSERT INTO content_entries (id,slug,type,title,body,status,visibility,published_at,author,created_at,updated_at,parent_id,menu_order,template_key,excerpt,featured_media,comment_status,ping_status,sticky,format,deleted_at,last_edited_by,type_definition_revision,status_definition_revision) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(entryId,'before',type.key,'Before','Before body',status.key,'public',null,'author-1',now,now,null,0,null,'',null,'open','open',0,null,null,'author-1',1,1).run()
  await binding.prepare(`INSERT INTO content_terms (id,taxonomy,slug,name,parent_id,depth,created_at) VALUES (?,?,?,?,?,?,?)`).bind(termId,'genre','fiction','Fiction',null,0,now).run()
  await binding.prepare(`INSERT INTO content_entry_terms (entry_id,term_id) VALUES (?,?)`).bind(entryId,termId).run()
  const definitionHash=await canonicalFieldGroupHash(group)
  await binding.prepare(`INSERT INTO field_definition_versions (group_key,revision,canonical_hash,definition,created_at,origin) VALUES (?,?,?,?,?,?)`).bind(group.key,1,definitionHash,JSON.stringify(group),now,'code').run()
  await binding.prepare(`INSERT INTO field_group_definitions (key,origin,version,active,current_revision,canonical_hash,definition,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)`).bind(group.key,'code',1,1,1,definitionHash,JSON.stringify(group),now,now).run()
  const encoded=encodeFieldValueNodes(group,{headline:'Before'},{entityType:'content',entityId:entryId,definitionRevision:1,nodeIdForPath:(path)=>`node:${path}`})
  for(const row of encoded) await binding.prepare(`INSERT INTO field_value_nodes (node_id,entity_type,entity_id,group_key,definition_revision,field_key,path,parent_node_id,row_id,layout_key,node_kind,ordinal,is_null,value_text,value_number,value_boolean,value_date_time,value_ref,value_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(row.nodeId,row.entityType,row.entityId,row.groupKey,row.definitionRevision,row.fieldKey,row.path,row.parentNodeId,row.rowId,row.layoutKey,row.nodeKind,row.ordinal,row.isNull?1:0,row.valueText,row.valueNumber,row.valueBoolean===null?null:row.valueBoolean?1:0,row.valueDateTime,row.valueRef,row.valueJson,now,now).run()
  const client=createD1Client<FieldsSchema>(binding as never)
  const contentPrincipal:ContentPrincipal=Object.freeze({id:'author-1',capabilities:new Set(['content.all'])})
  const contentEntry:ContentEntry=Object.freeze({id:entryId,slug:'before',type:type.key,title:'Before',body:'Before body',status:status.key,visibility:'public',publishedAt:null,author:'author-1',terms:[{id:termId,taxonomy:'genre',slug:'fiction',name:'Fiction',parentId:null,depth:0}],parentId:null,menuOrder:0,templateKey:null,excerpt:'',featuredMedia:null,commentStatus:'open',pingStatus:'open',passwordProtected:false,sticky:false,format:null,deletedAt:null,lastEditedBy:'author-1',typeDefinitionRevision:type.revision,statusDefinitionRevision:status.revision,createdAt:new Date(now),updatedAt:new Date(now)})
  const fieldsContext=Object.freeze({principal:Object.freeze({id:'author-1',capabilities:new Set(['fields.write'])}),authorization:Object.freeze({assert:()=>{},assertDefinitionMigration:()=>({policyVersion:'fields-policy-v1'})})})
  const expectedFieldsVersion=await canonicalFieldsMigrationHash({definitionVersions:{profile:1},values:{profile:{headline:'Before'}},blockDocument:null})
  return {miniflare,client,entryId,now,contentPrincipal,contentEntry,type,status,fieldsContext,expectedFieldsVersion}
}

describe('content + fields D1 prepared composition',()=>{
  it('commits one host-owned batch and rolls back every participant on guard or late failure',async()=>{
    const fixture=await createCompositeD1Fixture()
    const {client,entryId,now,contentPrincipal,contentEntry,type,status,fieldsContext,expectedFieldsVersion}=fixture
    try{
      let unauthorizedReads=0
      const unauthorizedDb:Pick<typeof client,'execute'|'prepare'>={execute:<Row extends Record<string,unknown>=Record<string,unknown>>(query:Parameters<typeof client.execute>[0])=>{unauthorizedReads++;return client.execute<Row>(query)},prepare:client.prepare.bind(client)}
      await expect(prepareContentRevisionD1(unauthorizedDb,{entry:contentEntry,type,status},Object.freeze({id:'intruder',capabilities:new Set<string>()}))).rejects.toMatchObject({name:'ContentAuthorizationError',operation:'edit',principalId:'intruder'})
      expect(unauthorizedReads).toBe(0)

      const content=await prepareContentRevisionD1(client,{entry:contentEntry,type,status},contentPrincipal)
      const fields=await prepareCaptureFieldsRevisionD1(client,{entityType:'content',entityId:entryId},{expectedVersion:expectedFieldsVersion,operationId:'fields:revision:1',parentRevisionId:content.result.revisionId},fieldsContext)
      const effect=client.prepare(sql`INSERT INTO host_effects (id) VALUES ('commit-1')`)
      await client.batch([...content.items,...fields.items,effect] as [D1BatchItem,...D1BatchItem[]])
      expect(await client.execute<{id:string}>(sql`SELECT id FROM content_revisions`)).toEqual([{id:content.result.revisionId}])
      expect(await client.execute<{id:string;parentRevisionId:string}>(sql`SELECT id,parent_revision_id AS "parentRevisionId" FROM field_revisions`)).toEqual([{id:fields.result.id,parentRevisionId:content.result.revisionId}])
      expect(await client.execute<{id:string}>(sql`SELECT id FROM host_effects`)).toEqual([{id:'commit-1'}])

      const replay=await prepareCaptureFieldsRevisionD1(client,{entityType:'content',entityId:entryId},{expectedVersion:expectedFieldsVersion,operationId:'fields:revision:1',parentRevisionId:content.result.revisionId},fieldsContext)
      expect(replay.result.id).toBe(fields.result.id)
      await client.batch(replay.items)
      expect((await client.execute<{count:number}>(sql`SELECT COUNT(*) AS count FROM field_revisions`))[0]?.count).toBe(1)

      const rollbackContent=await prepareContentRevisionD1(client,{entry:contentEntry,type,status},contentPrincipal)
      const rollbackFields=await prepareCaptureFieldsRevisionD1(client,{entityType:'content',entityId:entryId},{expectedVersion:expectedFieldsVersion,operationId:'fields:revision:rollback',parentRevisionId:rollbackContent.result.revisionId},fieldsContext)
      await expect(client.batch([...rollbackContent.items,...rollbackFields.items,client.prepare(sql`INSERT INTO host_effects (id) VALUES ('must-rollback')`),client.prepare(sql`INSERT INTO missing_table VALUES (1)`)] as [D1BatchItem,...D1BatchItem[]])).rejects.toSatisfy(isD1BatchError)
      expect((await client.execute<{count:number}>(sql`SELECT COUNT(*) AS count FROM content_revisions`))[0]?.count).toBe(1)
      expect((await client.execute<{count:number}>(sql`SELECT COUNT(*) AS count FROM field_revisions`))[0]?.count).toBe(1)
      expect(await client.execute(sql`SELECT id FROM host_effects WHERE id='must-rollback'`)).toEqual([])
      expect(await client.execute(sql`SELECT operation_id FROM fields_operation_receipts WHERE operation_id='fields:revision:rollback'`)).toEqual([])

      const staleContent=await prepareContentRevisionD1(client,{entry:contentEntry,type,status},contentPrincipal)
      await client.execute(sql`UPDATE content_entries SET updated_at='2026-08-23T06:00:01.000Z' WHERE id=${entryId}`)
      await expect(client.batch(staleContent.items)).rejects.toSatisfy(isD1BatchError)
      expect((await client.execute<{count:number}>(sql`SELECT COUNT(*) AS count FROM content_revisions`))[0]?.count).toBe(1)
      await client.execute(sql`UPDATE content_entries SET updated_at=${now} WHERE id=${entryId}`)

      const termRaceContent=await prepareContentRevisionD1(client,{entry:contentEntry,type,status},contentPrincipal)
      await client.execute(sql`DELETE FROM content_entry_terms WHERE entry_id=${entryId}`)
      await expect(client.batch(termRaceContent.items)).rejects.toSatisfy(isD1BatchError)
      expect((await client.execute<{count:number}>(sql`SELECT COUNT(*) AS count FROM content_revisions`))[0]?.count).toBe(1)
      await client.execute(sql`INSERT INTO content_entry_terms (entry_id,term_id) VALUES (${entryId},${contentEntry.terms[0]!.id})`)

      const staleFields=await prepareCaptureFieldsRevisionD1(client,{entityType:'content',entityId:entryId},{expectedVersion:expectedFieldsVersion,operationId:'fields:revision:stale',parentRevisionId:'parent-stale'},fieldsContext)
      await client.execute(sql`UPDATE field_value_nodes SET value_text='Raced' WHERE entity_type='content' AND entity_id=${entryId}`)
      await expect(client.batch(staleFields.items)).rejects.toSatisfy(isD1BatchError)
      expect(await client.execute(sql`SELECT operation_id FROM fields_operation_receipts WHERE operation_id='fields:revision:stale'`)).toEqual([])
      await client.execute(sql`UPDATE field_value_nodes SET value_text='Before' WHERE entity_type='content' AND entity_id=${entryId}`)

      const raceA=await prepareCaptureFieldsRevisionD1(client,{entityType:'content',entityId:entryId},{expectedVersion:expectedFieldsVersion,operationId:'fields:revision:race',parentRevisionId:'parent-race'},fieldsContext)
      const raceB=await prepareCaptureFieldsRevisionD1(client,{entityType:'content',entityId:entryId},{expectedVersion:expectedFieldsVersion,operationId:'fields:revision:race',parentRevisionId:'parent-race'},fieldsContext)
      const settled=await Promise.allSettled([client.batch(raceA.items),client.batch(raceB.items)])
      expect(settled.filter((item)=>item.status==='fulfilled')).toHaveLength(1)
      expect(settled.filter((item)=>item.status==='rejected')).toHaveLength(1)
      expect((await client.execute<{count:number}>(sql`SELECT COUNT(*) AS count FROM fields_operation_receipts WHERE operation_id='fields:revision:race'`))[0]?.count).toBe(1)
      expect((await client.execute<{count:number}>(sql`SELECT COUNT(*) AS count FROM field_revisions WHERE parent_revision_id='parent-race'`))[0]?.count).toBe(1)
    } finally { await fixture.miniflare.dispose() }
  },30_000)
})

async function d1CodeRegistry(): Promise<CodeFieldsRegistrySnapshot> {
  const version = 'consumer-code-v1'
  const groups = Object.freeze([defineFieldGroup(group)])
  const optionsPages = Object.freeze([])
  const blocks = Object.freeze([])
  const canonicalHash = await canonicalFieldsMigrationHash({ version, groups, optionsPages, blocks })
  return Object.freeze({ version, canonicalHash, groups, optionsPages, blocks })
}

const d1Remappers: FieldsImportRemappers = Object.freeze({
  entity: async (value: EntityRef) => value,
  user: async (value: string) => value,
  media: async (value: MediaFieldRef) => value,
  term: async (value: TermFieldRef) => value,
  reusableBlock: async (value: string) => value,
})

function d1ImportCommand(
  operationId: string,
  plan: { planId: string; manifestHash: string; scope: { tenantKey: string; entityTypes: readonly string[] } },
  journal?: FieldsImportJournal,
): FieldsImportCommand {
  return Object.freeze({
    operationId,
    expectedPlanId: plan.planId,
    expectedManifestHash: plan.manifestHash,
    scope: plan.scope,
    expectedJournalVersion: journal?.version ?? null,
    expectedSection: journal?.nextSection ?? null,
    expectedOffset: journal?.nextOffset ?? null,
  })
}

async function d1ImportPlan(fixture: Awaited<ReturnType<typeof createCompositeD1Fixture>>, title = 'Imported') {
  const registry = createFieldTypeRegistry()
  const code = await d1CodeRegistry()
  const canonicalHash = await canonicalFieldGroupHash(group)
  const manifest = {
    version: 1 as const,
    definitions: {
      groups: [group],
      versions: [{ groupKey: group.key, revision: 1, canonicalHash, definition: group, createdAt: fixture.now, origin: 'db' as const }],
      optionsPages: [], blocks: [], blockVersions: [],
    },
    entities: [{ sourceRef: { entityType: 'content', entityId: fixture.entryId }, values: { profile: { headline: title } }, definitionVersions: { profile: 1 } }],
    omissions: [],
  }
  const parsed = await parseFieldsImport(new TextEncoder().encode(JSON.stringify(manifest)), {
    maxBytes: 100_000, maxDefinitions: 100, maxEntities: 100, maxRevisions: 100, maxBlockNodes: 100, maxDepth: 12,
  }, registry)
  const scope = Object.freeze({ tenantKey: 'tenant-1', entityTypes: Object.freeze(['content']) })
  const plan = await planFieldsImport(fixture.client, scope, parsed, 'replaceMapped', d1Remappers, registry, code, fixture.fieldsContext)
  return { registry, code, plan }
}

async function d1Count(client: ReturnType<typeof createD1Client>, table: string): Promise<number> {
  const rows = await client.execute<{ count: number }>(sql.raw(`SELECT COUNT(*) AS count FROM ${table}`))
  return Number(rows[0]?.count ?? 0)
}

describe('fields D1 import public-seam acceptance', () => {
  it('composes the full lifecycle atomically with callback parity, replay, CAS guards, and JSON preservation', async () => {
    const fixture = await createCompositeD1Fixture()
    const { client } = fixture
    try {
      await client.execute(sql`UPDATE field_value_nodes SET value_text=NULL,value_json=${JSON.stringify({ nested: ['before'] })},legacy_source_ids=${JSON.stringify({ source: ['legacy-1'] })} WHERE entity_id=${fixture.entryId}`)
      const { registry, code, plan } = await d1ImportPlan(fixture)
      const staging = Object.freeze({ hostSessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbc1', visibility: 'hiddenUntilPublish' as const })
      const startCommand = d1ImportCommand('consumer:start', plan)
      const start = await prepareStartFieldsImportD1(client, plan, staging, startCommand, registry, code, fixture.fieldsContext)
      expect(await d1Count(client, 'fields_import_journal')).toBe(0)
      await client.batch(start.items)
      expect(start.result).toMatchObject({ state: 'planned', version: '0' })

      const startReplay = await prepareStartFieldsImportD1(client, plan, staging, startCommand, registry, code, fixture.fieldsContext)
      expect(startReplay.items).toHaveLength(1)
      expect(startReplay.result).toEqual(start.result)

      let journal = start.result
      while (journal.state !== 'staged') {
        const resumeCommand = d1ImportCommand(`consumer:resume:${journal.version}`, plan, journal)
        const prepared = await prepareResumeFieldsImportD1(client, journal.importId, 1, resumeCommand, registry, code, fixture.fieldsContext)
        const stale = { ...resumeCommand, expectedOffset: (resumeCommand.expectedOffset ?? 0) + 1 }
        await expect(prepareResumeFieldsImportD1(client, journal.importId, 1, stale, registry, code, fixture.fieldsContext)).rejects.toMatchObject({ code: 'stale-journal' })
        await client.batch(prepared.items)
        journal = prepared.result
      }
      expect(await client.execute(sql`SELECT node_id FROM field_value_nodes WHERE host_session_id=${journal.importId}`)).toEqual([])

      const publishCommand = d1ImportCommand('consumer:publish', plan, journal)
      const publish = await preparePublishFieldsImportD1(client, journal.importId, publishCommand, registry, code, fixture.fieldsContext)
      const countsBeforeFailure = await Promise.all(['field_group_definitions', 'field_value_nodes', 'fields_operation_receipts'].map((table) => d1Count(client, table)))
      await expect(client.batch([...publish.items, client.prepare(sql`INSERT INTO missing_final_participant VALUES (1)`)] as [D1BatchItem, ...D1BatchItem[]])).rejects.toSatisfy(isD1BatchError)
      expect(await Promise.all(['field_group_definitions', 'field_value_nodes', 'fields_operation_receipts'].map((table) => d1Count(client, table)))).toEqual(countsBeforeFailure)

      const [currentDefinition] = await client.execute<{ definition: string; shadowedDbVersion: number | null }>(sql`SELECT definition,shadowed_db_version AS "shadowedDbVersion" FROM field_group_definitions WHERE key='profile'`)
      const [immutableDefinition] = await client.execute<{ definition: string }>(sql`SELECT definition FROM field_definition_versions WHERE group_key='profile' AND revision=1`)
      if (!currentDefinition || !immutableDefinition) throw new Error('fields definition corpus fixture is unavailable')

      const definitionDrift = await preparePublishFieldsImportD1(client, journal.importId, publishCommand, registry, code, fixture.fieldsContext)
      await client.execute(sql`UPDATE field_group_definitions SET definition=${JSON.stringify({ drifted: true })} WHERE key='profile'`)
      await expect(client.batch(definitionDrift.items)).rejects.toSatisfy(isD1BatchError)
      await client.execute(sql`UPDATE field_group_definitions SET definition=${currentDefinition.definition} WHERE key='profile'`)

      const shadowDrift = await preparePublishFieldsImportD1(client, journal.importId, publishCommand, registry, code, fixture.fieldsContext)
      await client.execute(sql`UPDATE field_group_definitions SET shadowed_db_version=73 WHERE key='profile'`)
      await expect(client.batch(shadowDrift.items)).rejects.toSatisfy(isD1BatchError)
      await client.execute(sql`UPDATE field_group_definitions SET shadowed_db_version=${currentDefinition.shadowedDbVersion} WHERE key='profile'`)

      const immutableDrift = await preparePublishFieldsImportD1(client, journal.importId, publishCommand, registry, code, fixture.fieldsContext)
      await client.execute(sql`UPDATE field_definition_versions SET definition=${JSON.stringify({ drifted: true })} WHERE group_key='profile' AND revision=1`)
      await expect(client.batch(immutableDrift.items)).rejects.toSatisfy(isD1BatchError)
      await client.execute(sql`UPDATE field_definition_versions SET definition=${immutableDefinition.definition} WHERE group_key='profile' AND revision=1`)

      const competingA = await preparePublishFieldsImportD1(client, journal.importId, publishCommand, registry, code, fixture.fieldsContext)
      const competingB = await preparePublishFieldsImportD1(client, journal.importId, publishCommand, registry, code, fixture.fieldsContext)
      const settled = await Promise.allSettled([client.batch(competingA.items), client.batch(competingB.items)])
      expect(settled.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
      expect(settled.filter((result) => result.status === 'rejected')).toHaveLength(1)
      const published = competingA.result
      expect(published).toEqual(publish.result)
      expect((await client.execute<{ highWaterMark: string }>(sql`SELECT high_water_mark AS "highWaterMark" FROM fields_import_journal WHERE import_id=${journal.importId}`))[0]?.highWaterMark).toMatch(/^[0-9a-f]{64}$/)
      const valueRows = await client.execute<{ valueText: string | null; valueJson: string | null }>(sql`SELECT value_text AS "valueText",value_json AS "valueJson" FROM field_value_nodes WHERE entity_type='content' AND entity_id=${fixture.entryId}`)
      expect(valueRows).toEqual([expect.objectContaining({ valueText: 'Imported' })])
      expect(valueRows.every((row) => row.valueJson === null || row.valueJson !== 'null')).toBe(true)

      const replay = await preparePublishFieldsImportD1(client, journal.importId, publishCommand, registry, code, fixture.fieldsContext)
      expect(replay.items).toHaveLength(1)
      expect(replay.result).toEqual(published)

      const reversePlan = await planPublishedFieldsImportReverse(client, journal.importId, plan.scope, registry, code, fixture.fieldsContext)
      const reverseCommand = Object.freeze({
        ...d1ImportCommand('consumer:reverse', plan, published),
        expectedReversePlanId: reversePlan.reversePlanId,
        expectedPublishedValueCorpusVersion: reversePlan.publishedValueCorpusVersion,
      })
      const reverse = await prepareReversePublishedFieldsImportD1(client, reversePlan, reverseCommand, registry, code, fixture.fieldsContext)
      const countsBeforeReverseFailure = await Promise.all(['field_group_definitions', 'field_definition_versions', 'field_value_nodes', 'fields_operation_receipts'].map((table) => d1Count(client, table)))
      await expect(client.batch([...reverse.items, client.prepare(sql`INSERT INTO missing_final_participant VALUES (1)`)] as [D1BatchItem, ...D1BatchItem[]])).rejects.toSatisfy(isD1BatchError)
      expect(await Promise.all(['field_group_definitions', 'field_definition_versions', 'field_value_nodes', 'fields_operation_receipts'].map((table) => d1Count(client, table)))).toEqual(countsBeforeReverseFailure)
      await client.batch(reverse.items)
      expect(reverse.result.state).toBe('reversed')
      const restored = (await client.execute<{ valueText: string; valueJson: string; legacySourceIds: string }>(sql`SELECT value_text AS "valueText",value_json AS "valueJson",legacy_source_ids AS "legacySourceIds" FROM field_value_nodes WHERE entity_type='content' AND entity_id=${fixture.entryId}`))[0]
      expect(restored?.valueText).toBeNull()
      expect(JSON.parse(restored!.valueJson)).toEqual({ nested: ['before'] })
      expect(JSON.parse(restored!.legacySourceIds)).toEqual({ source: ['legacy-1'] })
    } finally { await fixture.miniflare.dispose() }
  }, 30_000)

  it('rolls back staged imports without partial writes when a final participant fails', async () => {
    const fixture = await createCompositeD1Fixture()
    try {
      const { registry, code, plan } = await d1ImportPlan(fixture, 'Never published')
      const staging = Object.freeze({ hostSessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbc2', visibility: 'hiddenUntilPublish' as const })
      const started = await prepareStartFieldsImportD1(fixture.client, plan, staging, d1ImportCommand('consumer:rollback:start', plan), registry, code, fixture.fieldsContext)
      await fixture.client.batch(started.items)
      const resumeCommand = d1ImportCommand('consumer:rollback:resume', plan, started.result)
      const resumed = await prepareResumeFieldsImportD1(fixture.client, started.result.importId, 1, resumeCommand, registry, code, fixture.fieldsContext)
      await fixture.client.batch(resumed.items)
      const rollbackCommand = d1ImportCommand('consumer:rollback', plan, resumed.result)
      await fixture.client.execute(sql`UPDATE field_group_definitions SET definition=${JSON.stringify({ cleanupDrift: true })} WHERE key='profile'`)
      const rollback = await prepareRollbackFieldsImportD1(fixture.client, resumed.result.importId, rollbackCommand, registry, code, fixture.fieldsContext)
      const stagedBefore = await d1Count(fixture.client, 'fields_import_staging')
      await expect(fixture.client.batch([...rollback.items, fixture.client.prepare(sql`INSERT INTO missing_final_participant VALUES (1)`)] as [D1BatchItem, ...D1BatchItem[]])).rejects.toSatisfy(isD1BatchError)
      expect(await d1Count(fixture.client, 'fields_import_staging')).toBe(stagedBefore)
      await fixture.client.batch(rollback.items)
      expect(rollback.result.state).toBe('rolledBack')
      expect(await d1Count(fixture.client, 'fields_import_staging')).toBe(0)
      expect(JSON.parse((await fixture.client.execute<{ definition: string }>(sql`SELECT definition FROM field_group_definitions WHERE key='profile'`))[0]!.definition)).toEqual({ cleanupDrift: true })
      expect((await fixture.client.execute<{ valueText: string }>(sql`SELECT value_text AS "valueText" FROM field_value_nodes WHERE entity_id=${fixture.entryId}`))[0]?.valueText).toBe('Before')
    } finally { await fixture.miniflare.dispose() }
  }, 30_000)
})
