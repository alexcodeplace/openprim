import { afterEach, describe, expect, it } from 'vitest'
import { Miniflare } from 'miniflare'
import { sql, type SQLWrapper } from 'drizzle-orm'
import {
  createD1Client,
  isD1BatchError,
  type D1BatchItem,
  type D1Client,
} from '@openprim/db/sqlite/d1'
import { startPg } from './pg-harness.js'
import { contentModelForwardMigrationSql, canonicalContentMigrationHash } from './migrations/content-model.js'
import { contentRevisionsMigrationSql } from './revisions.js'
import { contentTaxonomyMigrationSql } from './taxonomy.js'
import { bookType, admin } from './lifecycle.test-helpers.js'
import { normalizeContentStatusDefinition, type ContentStatusDefinition } from './status.js'
import { normalizeContentTypeDefinition } from './registry.js'
import type { ContentSchema } from './schema.js'
import {
  createDbContentImportJournal,
  exportContentD1,
  parseContentImport,
  planContentImport,
  planContentImportD1,
  startContentImport,
  prepareStartContentImportD1,
  prepareResumeContentImportD1 as prepareResumeWith,
  prepareStagedContentImportGuardD1,
  preparePublishContentImportD1,
  prepareRollbackContentImportD1,
  estimateRollbackContentImportD1,
  isContentImportError,
  prepareReversePublishedContentImportD1,
  resumeContentImport as resumeWith,
  publishContentImport,
  predictPublishedContentImportCorpus,
  rollbackContentImport,
  planPublishedContentImportReverse,
  planPublishedContentImportReverseD1,
  reversePublishedContentImport,
  type ContentExportBundle,
  type ContentImportAuthorization,
  type ContentImportCommand,
  type ContentImportLifecycleEffects,
  type ContentImportLimits,
  type ContentImportPlan,
  type ContentImportSession,
} from './index.js'

type WithoutDeps<Args extends unknown[]> = Required<Args> extends [...infer Rest, unknown] ? Rest : never
const deps = { sanitize: (html: string) => html }
const resumeContentImport = (...args: WithoutDeps<Parameters<typeof resumeWith>>) => resumeWith(...args, deps)
const prepareResumeContentImportD1 = (...args: WithoutDeps<Parameters<typeof prepareResumeWith>>) => prepareResumeWith(...args, deps)

const LEGACY_PG_DDL = `CREATE TABLE content_entries (
  id uuid PRIMARY KEY, slug text NOT NULL, type text NOT NULL, title text NOT NULL,
  body text NOT NULL, status text NOT NULL, visibility text NOT NULL,
  published_at timestamptz(3), author text NOT NULL,
  created_at timestamptz(3) NOT NULL, updated_at timestamptz(3) NOT NULL
)`
const fixed='2026-08-22T00:00:00.000Z'
const entryId='11111111-1111-4111-8111-111111111111'
const revisionId='22222222-2222-4222-8222-222222222222'
const limits:ContentImportLimits=Object.freeze({maxBytes:2_000_000,maxDefinitions:100,maxEntries:100,maxRevisions:100,batchSize:10})
const authorization:ContentImportAuthorization=Object.freeze({assert:async()=>({policyVersion:'policy-1'})})
const effects:ContentImportLifecycleEffects=Object.freeze({audit:{record:async()=>{}},outbox:{enqueue:async()=>{}}})
let stop:(()=>Promise<void>)|undefined
const d1Workers:Miniflare[]=[]
afterEach(async()=>{await stop?.();stop=undefined;await Promise.all(d1Workers.splice(0).map((worker)=>worker.dispose()))})

function draftStatus():ContentStatusDefinition{return {key:'draft',label:'Draft',published:false,internal:false,excludeFromSearch:true,publiclyQueryable:false,showInAdminAll:true,showInAdminStatusFilter:true,dateLabel:'lastModified',transitionInput:'none'}}
async function bundle():Promise<ContentExportBundle>{
  const type=normalizeContentTypeDefinition({...bookType(),statusKeys:['draft'],taxonomies:[]}),status=normalizeContentStatusDefinition(draftStatus()),typeHash=await canonicalContentMigrationHash(type),statusHash=await canonicalContentMigrationHash(status)
  const raw={version:1,generatedAt:fixed,types:[{key:'book',origin:'db',version:1,revision:1,active:true,canonicalHash:typeHash,definition:type,versions:[{revision:1,canonicalHash:typeHash,definition:type,origin:'db',createdAt:fixed}]}],statuses:[{key:'draft',origin:'db',version:1,revision:1,active:true,canonicalHash:statusHash,definition:status,versions:[{revision:1,canonicalHash:statusHash,definition:status,origin:'db',createdAt:fixed}]}],taxonomies:[],terms:[],entries:[{id:entryId,slug:'first-book',type:'book',title:'First Book',body:'Body',status:'draft',visibility:'public',publishedAt:null,author:'admin',createdAt:fixed,updatedAt:fixed,parentId:null,menuOrder:0,templateKey:'default',excerpt:'Excerpt',featuredMedia:null,commentStatus:'open',pingStatus:'closed',sticky:false,format:null,deletedAt:null,lastEditedBy:'admin',typeDefinitionRevision:1,statusDefinitionRevision:1,termIds:[]}],revisions:[{id:revisionId,entryId,seq:1,title:'First Book',body:'Body',slug:'first-book',type:'book',termIds:[],editor:'admin',createdAt:fixed}]}
  return JSON.parse(JSON.stringify(raw)) as ContentExportBundle
}
async function fixture(){const pg=await startPg();stop=pg.stop;await pg.db.execute(sql.raw(LEGACY_PG_DDL));for(const statement of contentModelForwardMigrationSql('postgres'))await pg.db.execute(sql.raw(statement));for(const statement of contentRevisionsMigrationSql().split(';').map((item)=>item.trim()).filter(Boolean))await pg.db.execute(sql.raw(statement));for(const statement of contentTaxonomyMigrationSql().split(';').map((item)=>item.trim()).filter(Boolean))await pg.db.execute(sql.raw(statement));return pg}
function command(plan:ContentImportPlan,session:ContentImportSession,operationId:string):ContentImportCommand{return Object.freeze({operationId,expectedPlanHash:plan.planHash,expectedManifestHash:plan.manifestHash,scope:plan.scope,requiredAuthority:plan.requiredAuthority,expectedAuthorizationPolicyVersion:plan.authorizationPolicyVersion,expectedJournalVersion:session.journalVersion,expectedSection:session.nextSection,expectedOffset:session.nextOffset})}
async function prepare(){const pg=await fixture(),manifest=await bundle(),journal=createDbContentImportJournal(),plan=await pg.db.transaction((tx)=>planContentImport(tx,authorization,admin,manifest,{scope:{tenantKey:'tenant-1',typeKeys:['book']},conflictPolicy:'mappedReplacement'}));expect(plan.conflicts).toEqual([]);const session=await pg.db.transaction((tx)=>startContentImport(tx,journal,authorization,admin,manifest,{plan,staging:{hostSessionId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',visibility:'hiddenUntilPublish'},operationId:'start:1'}));expect(session.id).toBe('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1');return {pg,manifest,journal,plan,session}}
async function stageAll(pg:Awaited<ReturnType<typeof startPg>>,manifest:ContentExportBundle,journal:ReturnType<typeof createDbContentImportJournal>,plan:ContentImportPlan,start:ContentImportSession){let session=start,index=0;while(session.state!=='staged'){const current=session;session=await pg.db.transaction((tx)=>resumeContentImport(tx,journal,authorization,admin,manifest,current.id,command(plan,current,`resume:${++index}`)))}return session}
function oneWinner(results:PromiseSettledResult<ContentImportSession>[]):void{expect(results.filter((result)=>result.status==='fulfilled')).toHaveLength(1);expect(results.filter((result)=>result.status==='rejected')).toHaveLength(1)}
function firstRow<Row>(value:unknown):Row{const rows=Array.isArray(value)?value:(value as {rows?:unknown})?.rows;if(!Array.isArray(rows)||rows.length===0)throw new Error('expected a database row');return rows[0] as Row}

type NativeD1Client=ReturnType<typeof createD1Client>
async function d1Fixture(batchSchema=false,shared?:{worker:Miniflare;database:string}):Promise<{client:NativeD1Client;dispose:()=>Promise<void>}> {
  const worker=shared?.worker??new Miniflare({modules:true,script:'export default { fetch(){ return new Response("ok") } }',d1Databases:['DB']})
  if(!shared)d1Workers.push(worker)
  const binding=await worker.getD1Database(shared?.database??'DB')
  const statements=[
    'CREATE TABLE content_entries (id TEXT PRIMARY KEY,slug TEXT NOT NULL,type TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,status TEXT NOT NULL,visibility TEXT NOT NULL,published_at TEXT,author TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL)',
    ...contentModelForwardMigrationSql('d1'),
    'CREATE TABLE content_revisions (seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,entry_id TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,slug TEXT NOT NULL,type TEXT NOT NULL,term_ids TEXT NOT NULL,snapshot TEXT,editor TEXT NOT NULL,created_at TEXT NOT NULL,host_session_id TEXT)',
    'CREATE TABLE content_taxonomies (key TEXT PRIMARY KEY,definition TEXT NOT NULL,created_at TEXT NOT NULL,updated_at TEXT NOT NULL)',
    'CREATE TABLE content_terms (id TEXT PRIMARY KEY,taxonomy TEXT NOT NULL,slug TEXT NOT NULL,name TEXT NOT NULL,parent_id TEXT,depth INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,host_session_id TEXT)',
    'CREATE TABLE content_entry_terms (entry_id TEXT NOT NULL,term_id TEXT NOT NULL,PRIMARY KEY(entry_id,term_id))',
    'CREATE TABLE import_test_effects (id TEXT PRIMARY KEY)',
  ]
  if(batchSchema){
    for(let offset=0;offset<statements.length;offset+=50)await binding.batch(statements.slice(offset,offset+50).map((statement)=>binding.prepare(statement)))
  }else{
    await binding.exec(statements[0]!)
    for(const statement of statements.slice(1))await binding.prepare(statement).run()
  }
  return {client:createD1Client(binding as never),dispose:async()=>{
    // A borrowed binding does not own the engine; its tracked owner closes it.
    if(shared)return
    await worker.dispose()
    const index=d1Workers.indexOf(worker)
    if(index>=0)d1Workers.splice(index,1)
  }}
}
async function d1Plan(client:NativeD1Client,manifest:ContentExportBundle):Promise<ContentImportPlan>{
  const plan=await planContentImport(client as never,authorization,admin,manifest,{scope:{tenantKey:'tenant-1',typeKeys:['book']},conflictPolicy:'mappedReplacement'})
  expect(plan.conflicts).toEqual([])
  return plan
}
async function d1StartAndStage(client:NativeD1Client,manifest:ContentExportBundle,plan:ContentImportPlan,suffix:string):Promise<ContentImportSession>{
  const started=await prepareStartContentImportD1(client as never,authorization,admin,manifest,{plan,staging:{hostSessionId:`aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa${suffix.padStart(2,'0')}`,visibility:'hiddenUntilPublish'},operationId:`d1:start:${suffix}`})
  await client.batch(started.items)
  let session=started.result,index=0
  while(session.state!=='staged'){
    const contribution=await prepareResumeContentImportD1(client as never,authorization,admin,manifest,session.id,command(plan,session,`d1:resume:${suffix}:${++index}`))
    await client.batch(contribution.items)
    session=contribution.result
  }
  return session
}
async function d1Count(client:NativeD1Client,table:string):Promise<number>{
  const [row]=await client.execute<{count:number}>(sql.raw(`SELECT COUNT(*) AS count FROM ${table}`))
  return Number(row?.count)
}
function uuidFor(index:number):string{return `30000000-0000-4000-8000-${String(index).padStart(12,'0')}`}
async function budgetBundle(assignedTerms:number,extraRevisions:number):Promise<ContentExportBundle>{
  const base=await bundle(),definition=normalizeContentTypeDefinition({...bookType(),statusKeys:['draft'],taxonomies:['topic']}),typeHash=await canonicalContentMigrationHash(definition),termIds=Array.from({length:assignedTerms},(_,index)=>uuidFor(index+1)),terms=termIds.map((id,index)=>({id,taxonomy:'topic',slug:`topic-${index+1}`,name:`Topic ${index+1}`,parentId:null,depth:0,createdAt:fixed})),entry={...(base.entries[0] as Record<string,unknown>),termIds},firstRevision={...(base.revisions[0] as Record<string,unknown>),termIds},revisions=[firstRevision,...Array.from({length:extraRevisions},(_,index)=>({...firstRevision,id:uuidFor(100+index),seq:index+2}))]
  return JSON.parse(JSON.stringify({...base,types:[{key:'book',origin:'db',version:1,revision:1,active:true,canonicalHash:typeHash,definition,versions:[{revision:1,canonicalHash:typeHash,definition,origin:'db',createdAt:fixed}]}],taxonomies:[{key:'topic',version:'1'}],terms,entries:[entry],revisions})) as ContentExportBundle
}
function countingD1(client:NativeD1Client,counter:{prepared:number}):D1Client<ContentSchema>{
  return {execute:<Row extends Record<string,unknown>>(query:SQLWrapper)=>client.execute<Row>(query),prepare:<Row=unknown>(query:SQLWrapper)=>{counter.prepared++;return client.prepare<Row>(query)}} as D1Client<ContentSchema>
}

describe('content import boundary guards',()=>{
  it('narrows duplicate-install errors structurally without accepting incomplete lookalikes',()=>{
    const duplicateCopy=Object.assign(new Error('content import limit'),{name:'ContentImportError',code:'limit',detail:'too large',field:'input'})
    expect(isContentImportError(duplicateCopy)).toBe(true)
    expect(isContentImportError({name:'ContentImportError',message:'content import limit',code:'limit'})).toBe(false)
    expect(isContentImportError({...duplicateCopy,code:'unknown'})).toBe(false)
  })

  it('rejects normalized-but-impossible timestamps with a typed validation error',async()=>{
    const manifest={...(await bundle()),generatedAt:'2026-02-30T00:00:00.000Z'}
    await expect(parseContentImport(new TextEncoder().encode(JSON.stringify(manifest)),limits)).rejects.toMatchObject({name:'ContentImportError',code:'validation',field:'generatedAt'})
  })

  it.each([
    { passwordProtected: 'secret' },
    { passwordProtected: 1 },
    { passwordProtected: null },
    { passwordProtected: { payload: 'secret' } },
    { PasswordProtected: true },
    { passwordProtected: false, metadata: { credential: true } },
  ])('rejects credential-shaped transfer data %#', async (snapshot) => {
    const original = await bundle()
    const input = { ...original, revisions: [{ ...(original.revisions[0] as Record<string, unknown>), snapshot }] }
    await expect(parseContentImport(new TextEncoder().encode(JSON.stringify(input)), limits))
      .rejects.toMatchObject({ name: 'ContentImportError', code: 'validation' })
  })
})

describe('native content import',()=>{
  it('exports committed native D1 entries above the bind-count limit and excludes hidden staging', async () => {
    const { client } = await d1Fixture(true)
    const manifest = await bundle()
    const plan = await d1Plan(client, manifest)
    const staged = await d1StartAndStage(client, manifest, plan, '53')
    const publish = await preparePublishContentImportD1(client as never, authorization, admin,
      staged.id, command(plan, staged, 'd1:export:publish'))
    await client.batch(publish.items)
    const extraIds = JSON.stringify(Array.from({ length: 101 }, (_value, index) => uuidFor(index + 1)))
    await client.execute(sql`INSERT INTO content_entries (id, slug, type, title, body, status, visibility,
      author, created_at, updated_at, last_edited_by, type_definition_revision, status_definition_revision, host_session_id)
      SELECT value, 'export-' || key, 'book', 'Export fixture', '', 'draft', 'public', 'admin',
        ${fixed}, ${fixed}, 'admin', 1, 1, CASE WHEN key = 100 THEN 'pending' ELSE NULL END
      FROM json_each(${extraIds})`)
    const selection = { typeKeys: ['book'], includeRevisions: true, limits: { ...limits, maxEntries: 110 } }
    const exported = await exportContentD1(client, admin, selection)
    expect(exported.entries).toHaveLength(101)
    expect(exported.entries.some((entry) => (entry as Record<string, unknown>).id === uuidFor(101))).toBe(false)
    expect(exported.revisions).toEqual([expect.objectContaining({ id: revisionId, entryId })])
    await expect(parseContentImport(new TextEncoder().encode(JSON.stringify(exported)), selection.limits)).resolves.toEqual(exported)

    let queries = 0
    const reader = { execute: (query: SQLWrapper) => { queries++; return client.execute(query) } }
    await expect(exportContentD1(reader, { id: 'denied', capabilities: new Set() }, selection))
      .rejects.toMatchObject({ name: 'ContentAuthorizationError' })
    expect(queries).toBe(1)
  }, 30_000)

  it('canonicalizes valid adapter timestamps but rejects corrupt persisted timestamp evidence',async()=>{
    const {client}=await d1Fixture(),manifest=await bundle(),type=manifest.types[0] as Record<string,unknown>,definition=type.definition,hash=String(type.canonicalHash)
    await client.execute(sql`INSERT INTO content_type_definitions (key,origin,version,active,current_revision,canonical_hash,definition,created_at,updated_at) VALUES ('book','db',1,1,1,${hash},${JSON.stringify(definition)},${fixed},${fixed})`)
    await client.execute(sql`INSERT INTO content_definition_versions (definition_kind,definition_key,revision,canonical_hash,definition,origin,created_at) VALUES ('type','book',1,${hash},${JSON.stringify(definition)},'db','not-a-date')`)
    await expect(planContentImport(client as never,authorization,admin,manifest,{scope:{tenantKey:'tenant-1',typeKeys:['book']},conflictPolicy:'mappedReplacement'})).rejects.toMatchObject({code:'integrity',detail:'definitionVersion.createdAt contains an invalid timestamp'})
  })

  it('reads more than a hundred D1 statuses, definition versions and taxonomies',async()=>{
    const {client}=await d1Fixture(),base=await bundle(),statuses=[] as Record<string,unknown>[],taxonomies=[] as Record<string,unknown>[]
    for(let index=0;index<101;index++){const key=`status-${index}`,definition=normalizeContentStatusDefinition({...draftStatus(),key,label:`Status ${index}`}),canonicalHash=await canonicalContentMigrationHash(definition);statuses.push({key,origin:'db',version:1,revision:1,active:true,canonicalHash,definition,versions:[{revision:1,canonicalHash,definition,origin:'db',createdAt:fixed}]});taxonomies.push({key:`taxonomy-${index}`,version:'1'})}
    const definition=normalizeContentTypeDefinition({...bookType(),statusKeys:['status-0'],taxonomies:[]}),canonicalHash=await canonicalContentMigrationHash(definition),manifest=JSON.parse(JSON.stringify({...base,types:[{key:'book',origin:'db',version:1,revision:1,active:true,canonicalHash,definition,versions:[{revision:1,canonicalHash,definition,origin:'db',createdAt:fixed}]}],statuses,taxonomies,terms:[],entries:[],revisions:[]})) as ContentExportBundle
    await expect(planContentImport(client as never,authorization,admin,manifest,{scope:{tenantKey:'tenant-1',typeKeys:['book']},conflictPolicy:'mappedReplacement'})).resolves.toMatchObject({counts:{statuses:101,taxonomies:101}})
  },30_000)

  it('prepares a D1 start without publishing a result or mutating before the host batch',async()=>{
    const pg=await fixture(),manifest=await bundle(),plan=await pg.db.transaction((tx)=>planContentImport(tx,authorization,admin,manifest,{scope:{tenantKey:'tenant-1',typeKeys:['book']},conflictPolicy:'mappedReplacement'})),prepared:SQLWrapper[]=[]
    const db={
      execute:<Row extends Record<string,unknown>>(query:SQLWrapper)=>pg.db.execute<Row>(query),
      prepare:<Row=unknown>(query:SQLWrapper)=>{prepared.push(query);return Object.freeze({}) as D1BatchItem<Row>},
    } as unknown as D1Client<ContentSchema>
    const contribution=await prepareStartContentImportD1(db,authorization,admin,manifest,{plan,staging:{hostSessionId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5',visibility:'hiddenUntilPublish'},operationId:'d1:start:1'})
    expect(contribution.items).toHaveLength(7);expect(prepared).toHaveLength(7);expect(contribution.result).toMatchObject({id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5',state:'validated',journalVersion:'0',nextSection:'type',nextOffset:0})
    expect(firstRow<{count:number}>(await pg.db.execute(sql`SELECT COUNT(*)::int AS count FROM content_import_journal`))).toMatchObject({count:0})
    expect(firstRow<{count:number}>(await pg.db.execute(sql`SELECT COUNT(*)::int AS count FROM content_lifecycle_journal`))).toMatchObject({count:0})
  })

  it('prepares a D1 resume as an all-or-nothing hidden-ledger contribution',async()=>{
    const {pg,manifest,plan,session}=await prepare(),stored=firstRow<{payload:unknown}>(await pg.db.execute(sql`SELECT payload FROM content_import_journal WHERE import_id=${session.id}`))!,payload=typeof stored.payload==='string'?JSON.parse(stored.payload):stored.payload,prepared:SQLWrapper[]=[]
    await pg.db.execute(sql`UPDATE content_import_journal SET payload=${JSON.stringify({...payload,plan})} WHERE import_id=${session.id}`)
    const db={execute:<Row extends Record<string,unknown>>(query:SQLWrapper)=>pg.db.execute<Row>(query),prepare:<Row=unknown>(query:SQLWrapper)=>{prepared.push(query);return Object.freeze({}) as D1BatchItem<Row>}} as unknown as D1Client<ContentSchema>
    const contribution=await prepareResumeContentImportD1(db,authorization,admin,manifest,session.id,command(plan,session,'d1:resume:1'))
    // Eight ledger operations plus the combined corpus and raw definition assertion.
    expect(contribution.items).toHaveLength(9);expect(prepared).toHaveLength(9);expect(contribution.result).toMatchObject({id:session.id,state:'applying',journalVersion:'1',appliedBatches:1,nextSection:'status',nextOffset:0})
    expect(firstRow<{version:number;state:string;count:number}>(await pg.db.execute(sql`SELECT version,state,(SELECT COUNT(*) FROM content_lifecycle_journal)::int AS count FROM content_import_journal WHERE import_id=${session.id}`))).toMatchObject({version:0,state:'validated',count:1})
    await expect(prepareResumeContentImportD1(db,authorization,admin,manifest,session.id,{...command(plan,session,'d1:resume:stale'),expectedOffset:1})).rejects.toMatchObject({code:'stale-journal'})
    expect(firstRow<{version:number;state:string}>(await pg.db.execute(sql`SELECT version,state FROM content_import_journal WHERE import_id=${session.id}`))).toMatchObject({version:0,state:'validated'})
  })

  it('prepares a deterministic read-only staged guard and rejects stale retained evidence',async()=>{
    const {pg,manifest,journal,plan,session:start}=await prepare(),initial=firstRow<{payload:unknown}>(await pg.db.execute(sql`SELECT payload FROM content_import_journal WHERE import_id=${start.id}`))!,initialPayload=typeof initial.payload==='string'?JSON.parse(initial.payload):initial.payload
    await pg.db.execute(sql`UPDATE content_import_journal SET payload=${JSON.stringify({...initialPayload,plan})} WHERE import_id=${start.id}`)
    const staged=await stageAll(pg,manifest,journal,plan,start),prepared:SQLWrapper[]=[]
    const db={execute:<Row extends Record<string,unknown>>(query:SQLWrapper)=>pg.db.execute<Row>(query),prepare:<Row=unknown>(query:SQLWrapper)=>{prepared.push(query);return Object.freeze({}) as D1BatchItem<Row>}} as unknown as D1Client<ContentSchema>
    const stagedCommand=command(plan,staged,'d1:staged-guard:unused')
    const first=await prepareStagedContentImportGuardD1(db,authorization,admin,staged.id,stagedCommand),second=await prepareStagedContentImportGuardD1(db,authorization,admin,staged.id,stagedCommand)
    expect(first.items).toHaveLength(1);expect(second.items).toHaveLength(1);expect(prepared).toHaveLength(2);expect(first.result).toEqual(staged);expect(second.result).toEqual(first.result)
    expect(firstRow<{state:string;version:number;receipts:number}>(await pg.db.execute(sql`SELECT state,version,(SELECT COUNT(*) FROM content_lifecycle_journal WHERE operation_id='d1:staged-guard:unused')::int AS receipts FROM content_import_journal WHERE import_id=${staged.id}`))).toMatchObject({state:'staged',version:Number(staged.journalVersion),receipts:0})
    const retained=firstRow<{payload:unknown}>(await pg.db.execute(sql`SELECT payload FROM content_import_journal WHERE import_id=${staged.id}`)),retainedPayload=typeof retained.payload==='string'?JSON.parse(retained.payload):retained.payload
    await pg.db.execute(sql`UPDATE content_import_journal SET payload=${JSON.stringify({...retainedPayload,plan:{...plan,manifestHash:'drifted'}})} WHERE import_id=${staged.id}`)
    await expect(prepareStagedContentImportGuardD1(db,authorization,admin,staged.id,stagedCommand)).rejects.toMatchObject({code:'integrity'})
  })

  it('authorizes a staged guard before journal lookup',async()=>{
    let reads=0
    const denied:ContentImportAuthorization=Object.freeze({assert:async()=>{throw new Error('denied')}})
    const db={execute:async()=>{reads++;return []},prepare:<Row=unknown>()=>Object.freeze({}) as D1BatchItem<Row>} as unknown as D1Client<ContentSchema>
    const fakePlan={planHash:'plan',manifestHash:'manifest',authorizationPolicyVersion:'policy-1',scope:{tenantKey:'tenant-1',typeKeys:['book']},requiredAuthority:[]} as unknown as ContentImportPlan
    const fakeSession={journalVersion:'1',nextSection:null,nextOffset:0} as ContentImportSession
    await expect(prepareStagedContentImportGuardD1(db,denied,admin,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa9',command(fakePlan,fakeSession,'guard:denied'))).rejects.toMatchObject({code:'authorization'})
    expect(reads).toBe(0)
  })

  it('rejects oversized native D1 planning scope before authorization or database access',async()=>{
    let authorizations=0,reads=0
    const trackingAuthorization:ContentImportAuthorization=Object.freeze({assert:async()=>{authorizations++;return {policyVersion:'policy-1'}}})
    const db={execute:async()=>{reads++;return []}}
    const manifest=await bundle(),typeKeys=Array.from({length:101},(_,index)=>`type-${index}`)
    await expect(planContentImportD1(db,trackingAuthorization,admin,manifest,{scope:{tenantKey:'tenant-1',typeKeys},conflictPolicy:'mappedReplacement'})).rejects.toMatchObject({code:'limit',field:'scope.typeKeys'})
    expect({authorizations,reads}).toEqual({authorizations:0,reads:0})
  })

  it('rejects an oversized native D1 scope before authorization or database access',async()=>{
    let authorizations=0,reads=0,prepares=0
    const trackingAuthorization:ContentImportAuthorization=Object.freeze({assert:async()=>{authorizations++;return {policyVersion:'policy-1'}}})
    const db={execute:async()=>{reads++;return []},prepare:<Row=unknown>()=>{prepares++;return Object.freeze({}) as D1BatchItem<Row>}} as unknown as D1Client<ContentSchema>
    const typeKeys=Array.from({length:101},(_,index)=>`type-${index}`),fakePlan={planHash:'plan',manifestHash:'manifest',authorizationPolicyVersion:'policy-1',scope:{tenantKey:'tenant-1',typeKeys},requiredAuthority:[]} as unknown as ContentImportPlan
    const fakeSession={journalVersion:'1',nextSection:null,nextOffset:0} as ContentImportSession
    await expect(prepareStagedContentImportGuardD1(db,trackingAuthorization,admin,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa9',command(fakePlan,fakeSession,'guard:oversized'))).rejects.toMatchObject({code:'limit',field:'scope.typeKeys'})
    expect({authorizations,reads,prepares}).toEqual({authorizations:0,reads:0,prepares:0})
  })

  it('rejects an exact D1 corpus guard that would exceed the per-statement bind ceiling',async()=>{
    const pg=await fixture(),manifest=await bundle(),typeKeys=['book',...Array.from({length:33},(_,index)=>`type-${index}`)],plan=await pg.db.transaction((tx)=>planContentImport(tx,authorization,admin,manifest,{scope:{tenantKey:'tenant-1',typeKeys},conflictPolicy:'mappedReplacement'})),prepares:SQLWrapper[]=[]
    const db={execute:<Row extends Record<string,unknown>>(query:SQLWrapper)=>pg.db.execute<Row>(query),prepare:<Row=unknown>(query:SQLWrapper)=>{prepares.push(query);return Object.freeze({}) as D1BatchItem<Row>}} as unknown as D1Client<ContentSchema>
    await expect(prepareStartContentImportD1(db,authorization,admin,manifest,{plan,staging:{hostSessionId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa8',visibility:'hiddenUntilPublish'},operationId:'d1:start:bind-limit'})).rejects.toMatchObject({code:'limit',field:'d1BindParameters'})
    expect(prepares).toHaveLength(0)
  })

  it('rejects a D1 publication plan that exceeds the atomic statement budget',async()=>{
    const pg=await fixture(),base=await bundle(),revisions=Array.from({length:40},(_,index)=>({...(base.revisions[0] as Record<string,unknown>),id:`22222222-2222-4222-8222-${String(index+1).padStart(12,'0')}`,seq:index+1})),manifest=JSON.parse(JSON.stringify({...base,revisions})) as ContentExportBundle,journal=createDbContentImportJournal(),plan=await pg.db.transaction((tx)=>planContentImport(tx,authorization,admin,manifest,{scope:{tenantKey:'tenant-1',typeKeys:['book']},conflictPolicy:'mappedReplacement'}))
    const start=await pg.db.transaction((tx)=>startContentImport(tx,journal,authorization,admin,manifest,{plan,staging:{hostSessionId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa6',visibility:'hiddenUntilPublish'},operationId:'budget:start'})),staged=await stageAll(pg,manifest,journal,plan,start)
    const db={execute:<Row extends Record<string,unknown>>(query:SQLWrapper)=>pg.db.execute<Row>(query),prepare:<Row=unknown>()=>Object.freeze({}) as D1BatchItem<Row>} as unknown as D1Client<ContentSchema>
    await expect(preparePublishContentImportD1(db,authorization,admin,staged.id,command(plan,staged,'budget:publish'))).rejects.toMatchObject({code:'limit',field:'d1Statements'})
    expect(firstRow<{state:string;receipts:number}>(await pg.db.execute(sql`SELECT state,(SELECT COUNT(*) FROM content_lifecycle_journal WHERE operation_id='budget:publish')::int AS receipts FROM content_import_journal WHERE import_id=${staged.id}`))).toMatchObject({state:'staged',receipts:0})
  })

  it('prepares D1 publication without exposing success or mutating before the host batch',async()=>{
    const {pg,manifest,journal,plan,session:start}=await prepare(),staged=await stageAll(pg,manifest,journal,plan,start),prepared:SQLWrapper[]=[]
    const db={execute:<Row extends Record<string,unknown>>(query:SQLWrapper)=>pg.db.execute<Row>(query),prepare:<Row=unknown>(query:SQLWrapper)=>{prepared.push(query);return Object.freeze({}) as D1BatchItem<Row>}} as unknown as D1Client<ContentSchema>
    const contribution=await preparePublishContentImportD1(db,authorization,admin,staged.id,command(plan,staged,'d1:publish:1'))
    expect(contribution.items.length).toBeGreaterThan(8);expect(prepared).toHaveLength(contribution.items.length);expect(contribution.result).toMatchObject({id:staged.id,state:'published',journalVersion:String(Number(staged.journalVersion)+1)});expect(contribution.result.publishedCorpusVersion).toMatch(/^[0-9a-f]{64}$/);expect(contribution.affectedCounts).toEqual({type:1,status:1,entry:1,revision:1})
    expect(firstRow<{state:string;version:number;entries:number;receipts:number}>(await pg.db.execute(sql`SELECT state,version,(SELECT COUNT(*) FROM content_entries)::int AS entries,(SELECT COUNT(*) FROM content_lifecycle_journal WHERE operation_id='d1:publish:1')::int AS receipts FROM content_import_journal WHERE import_id=${staged.id}`))).toMatchObject({state:'staged',version:Number(staged.journalVersion),entries:0,receipts:0})
    await expect(preparePublishContentImportD1(db,authorization,admin,staged.id,{...command(plan,staged,'d1:publish:stale'),expectedJournalVersion:'999'})).rejects.toMatchObject({code:'stale-journal'})
  })

  it('prepares published reverse as an atomic retryable contribution without exposing success before commit',async()=>{
    const {pg,manifest,journal,plan,session:start}=await prepare()
    const retained=firstRow<{payload:unknown}>(await pg.db.execute(sql`SELECT payload FROM content_import_journal WHERE import_id=${start.id}`)),retainedPayload=typeof retained.payload==='string'?JSON.parse(retained.payload):retained.payload
    await pg.db.execute(sql`UPDATE content_import_journal SET payload=${JSON.stringify({...retainedPayload,plan})} WHERE import_id=${start.id}`)
    const staged=await stageAll(pg,manifest,journal,plan,start),published=await pg.db.transaction((tx)=>publishContentImport(tx,journal,authorization,effects,admin,staged.id,command(plan,staged,'d1:reverse:publish'))),reversePlan=await pg.db.transaction((tx)=>planPublishedContentImportReverse(tx,journal,authorization,admin,published.id,{scope:plan.scope,requiredAuthority:plan.requiredAuthority,expectedPolicyVersion:plan.authorizationPolicyVersion})),reverseCommand={...command(plan,published,'d1:reverse:1'),expectedReversePlanHash:reversePlan.reversePlanHash,expectedPublishedCorpusVersion:reversePlan.publishedCorpusVersion},prepared:SQLWrapper[]=[]
    const db={execute:<Row extends Record<string,unknown>>(query:SQLWrapper)=>pg.db.execute<Row>(query),prepare:<Row=unknown>(query:SQLWrapper)=>{prepared.push(query);return Object.freeze({}) as D1BatchItem<Row>}} as unknown as D1Client<ContentSchema>
    const d1ReversePlan=await planPublishedContentImportReverseD1(db,authorization,admin,published.id,{scope:plan.scope,requiredAuthority:plan.requiredAuthority,expectedPolicyVersion:plan.authorizationPolicyVersion})
    expect(d1ReversePlan).toEqual(reversePlan)
    const contribution=await prepareReversePublishedContentImportD1(db,authorization,admin,d1ReversePlan,reverseCommand)
    expect(contribution.items.length).toBeGreaterThan(10);expect(prepared).toHaveLength(contribution.items.length);expect(contribution.result).toMatchObject({id:published.id,state:'reversed',journalVersion:String(Number(published.journalVersion)+2),publishedCorpusVersion:published.publishedCorpusVersion});expect(contribution.affectedCounts).toEqual(reversePlan.affectedCounts)
    const interpretAfterHostBatch=async():Promise<ContentImportSession>=>{await Promise.reject(new Error('injected final participant failure'));return contribution.result}
    await expect(interpretAfterHostBatch()).rejects.toThrow('injected final participant failure')
    expect(firstRow<{state:string;version:number;entries:number;receipts:number}>(await pg.db.execute(sql`SELECT state,version,(SELECT COUNT(*) FROM content_entries)::int AS entries,(SELECT COUNT(*) FROM content_lifecycle_journal WHERE operation_id='d1:reverse:1')::int AS receipts FROM content_import_journal WHERE import_id=${published.id}`))).toMatchObject({state:'published',version:Number(published.journalVersion),entries:1,receipts:0})
    await expect(prepareReversePublishedContentImportD1(db,authorization,admin,reversePlan,{...reverseCommand,expectedPublishedCorpusVersion:'changed'})).rejects.toMatchObject({code:'conflict'})
    expect(firstRow<{state:string;entries:number;receipts:number}>(await pg.db.execute(sql`SELECT state,(SELECT COUNT(*) FROM content_entries)::int AS entries,(SELECT COUNT(*) FROM content_lifecycle_journal WHERE operation_id='d1:reverse:1')::int AS receipts FROM content_import_journal WHERE import_id=${published.id}`))).toMatchObject({state:'published',entries:1,receipts:0})
  })

  it('reports exact conservative D1 rollback preflight and contribution metadata without mutation',async()=>{
    const {pg,manifest,journal,plan,session:start}=await prepare(),applying=await pg.db.transaction((tx)=>resumeContentImport(tx,journal,authorization,admin,manifest,start.id,command(plan,start,'d1:estimate:resume')))
    const db={execute:<Row extends Record<string,unknown>>(query:SQLWrapper)=>pg.db.execute<Row>(query),prepare:<Row=unknown>(query:SQLWrapper)=>Object.freeze({query}) as unknown as D1BatchItem<Row>} as unknown as D1Client<ContentSchema>
    const rollbackCommand=command(plan,applying,'d1:estimate:rollback'),first=await estimateRollbackContentImportD1(db,authorization,admin,applying,rollbackCommand),second=await estimateRollbackContentImportD1(db,authorization,admin,applying,rollbackCommand)
    expect(first).toEqual(second);expect(first).toMatchObject({preflightQueries:3,contributionItems:8});expect(first.coordinateHash).toMatch(/^[0-9a-f]{64}$/)
    expect(firstRow<{state:string;version:number;receipts:number}>(await pg.db.execute(sql`SELECT state,version,(SELECT COUNT(*) FROM content_lifecycle_journal WHERE operation_id='d1:estimate:rollback')::int AS receipts FROM content_import_journal WHERE import_id=${applying.id}`))).toMatchObject({state:'applying',version:Number(applying.journalVersion),receipts:0})
    await expect(estimateRollbackContentImportD1(db,authorization,admin,{...applying,nextOffset:applying.nextOffset+1},rollbackCommand)).rejects.toMatchObject({code:'stale-journal'})
  })

  it('prepares D1 rollback as an atomic terminal result without exposing it before commit',async()=>{
    const {pg,manifest,journal,plan,session:start}=await prepare(),applying=await pg.db.transaction((tx)=>resumeContentImport(tx,journal,authorization,admin,manifest,start.id,command(plan,start,'d1:rollback:resume'))),prepared:SQLWrapper[]=[]
    const db={execute:<Row extends Record<string,unknown>>(query:SQLWrapper)=>pg.db.execute<Row>(query),prepare:<Row=unknown>(query:SQLWrapper)=>{prepared.push(query);return Object.freeze({}) as D1BatchItem<Row>}} as unknown as D1Client<ContentSchema>
    await pg.db.execute(sql`INSERT INTO content_status_definitions (key,origin,version,active,current_revision,canonical_hash,definition,created_at,updated_at) VALUES ('cleanup-drift','code',1,true,1,${'c'.repeat(64)},${JSON.stringify({key:'cleanup-drift'})},${new Date().toISOString()},${new Date().toISOString()})`)
    const contribution=await prepareRollbackContentImportD1(db,authorization,admin,applying.id,command(plan,applying,'d1:rollback:1'))
    expect(contribution.items).toHaveLength(8);expect(prepared).toHaveLength(8);expect(contribution.result).toMatchObject({id:applying.id,state:'rolledBack',journalVersion:String(Number(applying.journalVersion)+1),nextSection:null,nextOffset:0});expect(contribution.affectedCounts).toEqual({type:1})
    expect(firstRow<{state:string;version:number;batches:number;receipts:number;entries:number}>(await pg.db.execute(sql`SELECT state,version,jsonb_array_length(payload->'batches')::int AS batches,(SELECT COUNT(*) FROM content_lifecycle_journal WHERE operation_id='d1:rollback:1')::int AS receipts,(SELECT COUNT(*) FROM content_entries)::int AS entries FROM content_import_journal WHERE import_id=${applying.id}`))).toMatchObject({state:'applying',version:Number(applying.journalVersion),batches:1,receipts:0,entries:0})
    await expect(prepareRollbackContentImportD1(db,authorization,admin,applying.id,{...command(plan,applying,'d1:rollback:stale'),expectedJournalVersion:'999'})).rejects.toMatchObject({code:'stale-journal'})
    expect(firstRow<{state:string;version:number;batches:number}>(await pg.db.execute(sql`SELECT state,version,jsonb_array_length(payload->'batches')::int AS batches FROM content_import_journal WHERE import_id=${applying.id}`))).toMatchObject({state:'applying',version:Number(applying.journalVersion),batches:1})
  })

  it('enforces the native D1 statement budget before publish or reverse arrays are materialized',async()=>{
    const budgetWorker=new Miniflare({modules:true,script:'export default { fetch(){ return new Response("ok") } }',d1Databases:{ACCEPTED:'00000000-0000-4000-8000-000000000040',REJECTED:'00000000-0000-4000-8000-000000000041',EXACT:'00000000-0000-4000-8000-000000000042',OVER:'00000000-0000-4000-8000-000000000043'}})
    d1Workers.push(budgetWorker)
    const acceptedFixture=await d1Fixture(true,{worker:budgetWorker,database:'ACCEPTED'}),acceptedManifest=await budgetBundle(17,3),acceptedPlan=await d1Plan(acceptedFixture.client,acceptedManifest),acceptedStaged=await d1StartAndStage(acceptedFixture.client,acceptedManifest,acceptedPlan,'40'),acceptedCounter={prepared:0}
    const acceptedPublish=await preparePublishContentImportD1(countingD1(acceptedFixture.client,acceptedCounter),authorization,admin,acceptedStaged.id,command(acceptedPlan,acceptedStaged,'budget:publish:49'))
    expect(acceptedPublish.items).toHaveLength(50);expect(acceptedCounter.prepared).toBe(50)

    const rejectedFixture=await d1Fixture(true,{worker:budgetWorker,database:'REJECTED'}),rejectedManifest=await budgetBundle(18,2),rejectedPlan=await d1Plan(rejectedFixture.client,rejectedManifest),rejectedStaged=await d1StartAndStage(rejectedFixture.client,rejectedManifest,rejectedPlan,'41'),rejectedCounter={prepared:0}
    await expect(preparePublishContentImportD1(countingD1(rejectedFixture.client,rejectedCounter),authorization,admin,rejectedStaged.id,command(rejectedPlan,rejectedStaged,'budget:publish:51'))).rejects.toMatchObject({code:'limit',field:'d1Statements'})
    expect(rejectedCounter.prepared).toBe(0)

    const exactFixture=await d1Fixture(true,{worker:budgetWorker,database:'EXACT'}),exactManifest=await budgetBundle(12,0)
    const retainedTerm = uuidFor(89)
    await exactFixture.client.execute(sql`INSERT INTO content_terms (id,taxonomy,slug,name,depth,created_at)
      VALUES (${retainedTerm},'topic','retained','Retained',0,${fixed})`)
    await exactFixture.client.execute(sql`INSERT INTO content_entries
      (id,slug,type,title,body,status,visibility,author,last_edited_by,created_at,updated_at)
      VALUES (${entryId},'first-book','book','Before','Before','draft','public','admin','admin',${fixed},${fixed})`)
    await exactFixture.client.execute(sql`INSERT INTO content_entry_terms (entry_id,term_id) VALUES (${entryId},${retainedTerm})`)
    const exactPlan=await d1Plan(exactFixture.client,exactManifest),exactStaged=await d1StartAndStage(exactFixture.client,exactManifest,exactPlan,'42'),exactPublish=await preparePublishContentImportD1(exactFixture.client as never,authorization,admin,exactStaged.id,command(exactPlan,exactStaged,'budget:reverse:publish:50'))
    await exactFixture.client.batch(exactPublish.items)
    const exactReversePlan=await planPublishedContentImportReverseD1(exactFixture.client as never,authorization,admin,exactPublish.result.id,{scope:exactPlan.scope,requiredAuthority:exactPlan.requiredAuthority,expectedPolicyVersion:exactPlan.authorizationPolicyVersion}),exactCounter={prepared:0},exactReverseCommand={...command(exactPlan,exactPublish.result,'budget:reverse:50'),expectedReversePlanHash:exactReversePlan.reversePlanHash,expectedPublishedCorpusVersion:exactReversePlan.publishedCorpusVersion}
    const exactReverse=await prepareReversePublishedContentImportD1(countingD1(exactFixture.client,exactCounter),authorization,admin,exactReversePlan,exactReverseCommand)
    expect(exactReverse.items).toHaveLength(50);expect(exactCounter.prepared).toBe(50)
    await exactFixture.client.batch(exactReverse.items)
    expect(await exactFixture.client.execute(sql`SELECT term_id FROM content_entry_terms WHERE entry_id = ${entryId}`))
      .toEqual([{ term_id: retainedTerm }])

    const overFixture=await d1Fixture(true,{worker:budgetWorker,database:'OVER'}),overManifest=await budgetBundle(13,0),overPlan=await d1Plan(overFixture.client,overManifest),overStaged=await d1StartAndStage(overFixture.client,overManifest,overPlan,'43'),overPublish=await preparePublishContentImportD1(overFixture.client as never,authorization,admin,overStaged.id,command(overPlan,overStaged,'budget:reverse:publish:51'))
    await overFixture.client.batch(overPublish.items)
    const overReversePlan=await planPublishedContentImportReverseD1(overFixture.client as never,authorization,admin,overPublish.result.id,{scope:overPlan.scope,requiredAuthority:overPlan.requiredAuthority,expectedPolicyVersion:overPlan.authorizationPolicyVersion}),overCounter={prepared:0},overReverseCommand={...command(overPlan,overPublish.result,'budget:reverse:51'),expectedReversePlanHash:overReversePlan.reversePlanHash,expectedPublishedCorpusVersion:overReversePlan.publishedCorpusVersion}
    await expect(prepareReversePublishedContentImportD1(countingD1(overFixture.client,overCounter),authorization,admin,overReversePlan,overReverseCommand)).rejects.toMatchObject({code:'limit',field:'d1Statements'})
    expect(overCounter.prepared).toBe(0)
  },60_000)

  it('fails D1 start and resume atomically when their exact pre-state corpus changes after preparation',async()=>{
    const {client}=await d1Fixture(),manifest=await bundle(),plan=await d1Plan(client,manifest),start=await prepareStartContentImportD1(client as never,authorization,admin,manifest,{plan,staging:{hostSessionId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa44',visibility:'hiddenUntilPublish'},operationId:'race:start:corpus'})
    const typeDefinition=(manifest.types[0] as Record<string,unknown>).definition
    await client.execute(sql`INSERT INTO content_type_definitions (key,origin,version,active,current_revision,canonical_hash,definition,created_at,updated_at) VALUES ('book','code',1,1,1,${'a'.repeat(64)},${JSON.stringify(typeDefinition)},${fixed},${fixed})`)
    await expect(client.batch([...start.items,client.prepare(sql`INSERT INTO import_test_effects (id) VALUES ('start')`)] as [D1BatchItem,...D1BatchItem[]])).rejects.toSatisfy(isD1BatchError)
    expect(await d1Count(client,'content_import_journal')).toBe(0);expect(await d1Count(client,'content_lifecycle_journal')).toBe(0);expect(await d1Count(client,'import_test_effects')).toBe(0)
    await client.execute(sql`DELETE FROM content_type_definitions WHERE key='book'`)
    await client.batch(start.items)

    const resume=await prepareResumeContentImportD1(client as never,authorization,admin,manifest,start.result.id,command(plan,start.result,'race:resume:corpus'))
    const statusDefinition=(manifest.statuses[0] as Record<string,unknown>).definition
    await client.execute(sql`INSERT INTO content_status_definitions (key,origin,version,active,current_revision,canonical_hash,definition,created_at,updated_at) VALUES ('draft','code',1,1,1,${'b'.repeat(64)},${JSON.stringify(statusDefinition)},${fixed},${fixed})`)
    await expect(client.batch([...resume.items,client.prepare(sql`INSERT INTO import_test_effects (id) VALUES ('resume')`)] as [D1BatchItem,...D1BatchItem[]])).rejects.toSatisfy(isD1BatchError)
    expect((await client.execute<{state:string;version:number}>(sql`SELECT state,version FROM content_import_journal WHERE import_id=${start.result.id}`))[0]).toMatchObject({state:'validated',version:0})
    expect(await d1Count(client,'content_lifecycle_journal')).toBe(1);expect(await d1Count(client,'import_test_effects')).toBe(0)
  },30_000)

  it('proves replacement mutations through the exact D1 publication projection', async () => {
    const { client } = await d1Fixture(true)
    const manifest = await budgetBundle(1, 0)
    const updatedTerm = uuidFor(1), priorTerm = uuidFor(89)
    await client.execute(sql`INSERT INTO content_terms (id,taxonomy,slug,name,depth,created_at)
      VALUES (${updatedTerm},'topic','topic-1','Before',0,${fixed}),
        (${priorTerm},'topic','retained','Retained',0,${fixed})`)
    await client.execute(sql`INSERT INTO content_entries
      (id,slug,type,title,body,status,visibility,author,last_edited_by,created_at,updated_at)
      VALUES (${entryId},'first-book','book','Before','Before','draft','public','admin','admin',${fixed},${fixed})`)
    await client.execute(sql`INSERT INTO content_entry_terms (entry_id,term_id) VALUES (${entryId},${priorTerm})`)
    const plan = await d1Plan(client, manifest)
    const staged = await d1StartAndStage(client, manifest, plan, '49')
    const input = command(plan, staged, 'replace:publication')
    const contribution = await preparePublishContentImportD1(client as never, authorization, admin, staged.id, input)
    expect(contribution.items).toHaveLength(14)

    const batch = [...contribution.items, client.prepare(sql`INSERT INTO import_test_effects (id) VALUES ('publish')`)] as [D1BatchItem, ...D1BatchItem[]]
    for (const [operation, table] of [['UPDATE', 'content_terms'], ['UPDATE', 'content_entries'], ['DELETE', 'content_entry_terms']]) {
      await client.execute(sql.raw(`CREATE TRIGGER suppress_write BEFORE ${operation} ON ${table}
        BEGIN SELECT RAISE(IGNORE); END`))
      await expect(client.batch(batch)).rejects.toSatisfy(isD1BatchError)
      expect(await client.execute(sql`SELECT state FROM content_import_journal WHERE import_id = ${staged.id}`))
        .toEqual([{ state: 'staged' }])
      expect(await client.execute(sql`SELECT title FROM content_entries WHERE id = ${entryId}`))
        .toEqual([{ title: 'Before' }])
      expect(await client.execute(sql`SELECT term_id AS "termId" FROM content_entry_terms WHERE entry_id = ${entryId}`))
        .toEqual([{ termId: priorTerm }])
      expect(await client.execute(sql`SELECT name FROM content_terms WHERE id = ${updatedTerm}`))
        .toEqual([{ name: 'Before' }])
      expect(await client.execute(sql`SELECT state FROM content_lifecycle_journal WHERE operation_id = ${input.operationId}`))
        .toEqual([])
      expect(await d1Count(client, 'import_test_effects')).toBe(0)
      await client.execute(sql`DROP TRIGGER suppress_write`)
    }

    await client.batch(batch)
    expect(await client.execute(sql`SELECT title FROM content_entries WHERE id = ${entryId}`))
      .toEqual([{ title: 'First Book' }])
    expect(await client.execute(sql`SELECT name FROM content_terms WHERE id = ${updatedTerm}`))
      .toEqual([{ name: 'Topic 1' }])
    expect(await client.execute(sql`SELECT term_id AS "termId" FROM content_entry_terms WHERE entry_id = ${entryId}`))
      .toEqual([{ termId: updatedTerm }])
    expect(await d1Count(client, 'import_test_effects')).toBe(1)
  }, 30_000)

  it('keeps the D1 row check when the published definition excludes a replaced term', async () => {
    const { client } = await d1Fixture(true)
    const withTopic = await budgetBundle(1, 0)
    const manifest = { ...withTopic, entries: [], revisions: [] }
    const definition = normalizeContentTypeDefinition({ ...bookType(), statusKeys: ['draft'], taxonomies: [] })
    const hash = await canonicalContentMigrationHash(definition)
    const term = uuidFor(1)
    await client.execute(sql`INSERT INTO content_type_definitions
      (key,origin,version,active,current_revision,canonical_hash,definition,created_at,updated_at)
      VALUES ('book','code',1,1,1,${hash},${JSON.stringify(definition)},${fixed},${fixed})`)
    await client.execute(sql`INSERT INTO content_definition_versions
      (definition_kind,definition_key,revision,canonical_hash,definition,origin,created_at)
      VALUES ('type','book',1,${hash},${JSON.stringify(definition)},'code',${fixed})`)
    await client.execute(sql`INSERT INTO content_terms (id,taxonomy,slug,name,depth,created_at)
      VALUES (${term},'topic','topic-1','Before',0,${fixed})`)
    const plan = await d1Plan(client, manifest)
    const staged = await d1StartAndStage(client, manifest, plan, '50')
    const publish = await preparePublishContentImportD1(client as never, authorization, admin, staged.id,
      command(plan, staged, 'replace:term:outside-projection'))

    await client.execute(sql`CREATE TRIGGER suppress_term_update BEFORE UPDATE ON content_terms
      BEGIN SELECT RAISE(IGNORE); END`)
    await expect(client.batch(publish.items)).rejects.toSatisfy(isD1BatchError)
    expect(await client.execute(sql`SELECT state FROM content_import_journal WHERE import_id = ${staged.id}`))
      .toEqual([{ state: 'staged' }])

    await client.execute(sql`DROP TRIGGER suppress_term_update`)
    await client.batch(publish.items)
    expect(await client.execute(sql`SELECT name FROM content_terms WHERE id = ${term}`))
      .toEqual([{ name: 'Topic 1' }])
  }, 30_000)

  it('aborts D1 publish and replay host effects on corpus, receipt-byte, or journal-byte races',async()=>{
    const {client}=await d1Fixture(true),manifest=await bundle(),plan=await d1Plan(client,manifest),staged=await d1StartAndStage(client,manifest,plan,'45'),publishCommand=command(plan,staged,'race:publish:replay')
    await client.execute(sql`INSERT INTO content_lifecycle_journal
      (id, operation_id, kind, state, payload, created_at, updated_at)
      VALUES (${crypto.randomUUID()}, ${publishCommand.operationId}, 'content:import:publish', 'committed', NULL, ${fixed}, ${fixed})`)
    await expect(preparePublishContentImportD1(client, authorization, admin, staged.id, publishCommand))
      .rejects.toMatchObject({ code: 'integrity' })
    await client.execute(sql`DELETE FROM content_lifecycle_journal WHERE operation_id = ${publishCommand.operationId}`)
    let reads = 0
    const corpusRace = await preparePublishContentImportD1({
      async execute(query) { reads++; return client.execute(query) },
      prepare: client.prepare,
    }, authorization, admin, staged.id, publishCommand)
    expect(reads).toBe(5)
    const intruderId='99999999-9999-4999-8999-999999999999'
    await client.execute(sql`INSERT INTO content_entries (id,slug,type,title,body,status,visibility,published_at,author,created_at,updated_at,parent_id,menu_order,template_key,excerpt,featured_media,comment_status,ping_status,sticky,format,deleted_at,last_edited_by,type_definition_revision,status_definition_revision) VALUES (${intruderId},'intruder','book','Intruder','','draft','public',NULL,'admin',${fixed},${fixed},NULL,0,NULL,'',NULL,'closed','closed',0,NULL,NULL,'admin',1,1)`)
    await expect(client.batch([...corpusRace.items,client.prepare(sql`INSERT INTO import_test_effects (id) VALUES ('corpus')`)] as [D1BatchItem,...D1BatchItem[]])).rejects.toSatisfy(isD1BatchError)
    expect((await client.execute<{state:string;version:number}>(sql`SELECT state,version FROM content_import_journal WHERE import_id=${staged.id}`))[0]).toMatchObject({state:'staged',version:Number(staged.journalVersion)})
    expect(await d1Count(client,'content_entries')).toBe(1);expect(await d1Count(client,'content_definition_versions')).toBe(0);expect(await d1Count(client,'import_test_effects')).toBe(0)
    await client.execute(sql`DELETE FROM content_entries WHERE id=${intruderId}`)

    const publish=await preparePublishContentImportD1(client as never,authorization,admin,staged.id,publishCommand)
    await client.batch(publish.items)
    const receiptRow=(await client.execute<{payload:string}>(sql`SELECT payload FROM content_lifecycle_journal WHERE operation_id=${publishCommand.operationId}`))[0]!,journalRow=(await client.execute<{payload:string}>(sql`SELECT payload FROM content_import_journal WHERE import_id=${staged.id}`))[0]!

    const receiptReplay=await preparePublishContentImportD1(client as never,authorization,admin,staged.id,publishCommand)
    await client.execute(sql`UPDATE content_lifecycle_journal SET payload=${`${receiptRow.payload} `} WHERE operation_id=${publishCommand.operationId}`)
    await expect(client.batch([...receiptReplay.items,client.prepare(sql`INSERT INTO import_test_effects (id) VALUES ('receipt')`)] as [D1BatchItem,...D1BatchItem[]])).rejects.toSatisfy(isD1BatchError)
    expect(await d1Count(client,'content_entries')).toBe(1);expect(await d1Count(client,'import_test_effects')).toBe(0)
    await client.execute(sql`UPDATE content_lifecycle_journal SET payload=${receiptRow.payload} WHERE operation_id=${publishCommand.operationId}`)

    const journalReplay=await preparePublishContentImportD1(client as never,authorization,admin,staged.id,publishCommand)
    await client.execute(sql`UPDATE content_import_journal SET payload=${` ${journalRow.payload}`} WHERE import_id=${staged.id}`)
    await expect(client.batch([...journalReplay.items,client.prepare(sql`INSERT INTO import_test_effects (id) VALUES ('journal')`)] as [D1BatchItem,...D1BatchItem[]])).rejects.toSatisfy(isD1BatchError)
    expect((await client.execute<{state:string;version:number}>(sql`SELECT state,version FROM content_import_journal WHERE import_id=${staged.id}`))[0]).toMatchObject({state:'published',version:Number(publish.result.journalVersion)})
    expect(await d1Count(client,'content_entries')).toBe(1);expect(await d1Count(client,'import_test_effects')).toBe(0)
  },30_000)

  it('reverses only session-inserted immutable versions and preserves a reused D1 version',async()=>{
    const {client}=await d1Fixture(true),manifest=await bundle(),type=manifest.types[0] as Record<string,unknown>,version=(type.versions as readonly Record<string,unknown>[])[0]!
    await client.execute(sql`INSERT INTO content_definition_versions (definition_kind,definition_key,revision,canonical_hash,definition,origin,created_at) VALUES ('type','book',${Number(version.revision)},${String(version.canonicalHash)},${JSON.stringify(version.definition)},'db',${String(version.createdAt)})`)
    const plan=await d1Plan(client,manifest),staged=await d1StartAndStage(client,manifest,plan,'46'),publishedContribution=await preparePublishContentImportD1(client as never,authorization,admin,staged.id,command(plan,staged,'reuse:publish'))
    await client.batch(publishedContribution.items)
    expect(await d1Count(client,'content_definition_versions')).toBe(2)
    const reversePlan=await planPublishedContentImportReverseD1(client as never,authorization,admin,publishedContribution.result.id,{scope:plan.scope,requiredAuthority:plan.requiredAuthority,expectedPolicyVersion:plan.authorizationPolicyVersion}),reverseCommand={...command(plan,publishedContribution.result,'reuse:reverse'),expectedReversePlanHash:reversePlan.reversePlanHash,expectedPublishedCorpusVersion:reversePlan.publishedCorpusVersion},reverse=await prepareReversePublishedContentImportD1(client as never,authorization,admin,reversePlan,reverseCommand)
    await client.batch(reverse.items)
    expect((await client.execute<{origin:string;hostSessionId:string|null}>(sql`SELECT origin,host_session_id AS "hostSessionId" FROM content_definition_versions WHERE definition_kind='type' AND definition_key='book' AND revision=1`))[0]).toEqual({origin:'db',hostSessionId:null})
    expect(await d1Count(client,'content_definition_versions')).toBe(1);expect(await d1Count(client,'content_type_definitions')).toBe(0);expect(await d1Count(client,'content_status_definitions')).toBe(0)
  },30_000)

  it('projects D1 corpus terms when publication removes a taxonomy',async()=>{
    const {client}=await d1Fixture(true),base=await bundle(),oldDefinition=normalizeContentTypeDefinition({...bookType(),statusKeys:['draft'],taxonomies:['topic']}),oldHash=await canonicalContentMigrationHash(oldDefinition),manifest=JSON.parse(JSON.stringify({...base,entries:[],revisions:[]})) as ContentExportBundle
    await client.execute(sql`INSERT INTO content_type_definitions (key,origin,version,active,current_revision,canonical_hash,definition,created_at,updated_at) VALUES ('book','db',1,1,1,${oldHash},${JSON.stringify(oldDefinition)},${fixed},${fixed})`)
    await client.execute(sql`INSERT INTO content_definition_versions (definition_kind,definition_key,revision,canonical_hash,definition,origin,created_at) VALUES ('type','book',1,${oldHash},${JSON.stringify(oldDefinition)},'db',${fixed})`)
    await client.execute(sql`INSERT INTO content_terms (id,taxonomy,slug,name,parent_id,depth,created_at) VALUES (${uuidFor(201)},'topic','existing','Existing',NULL,0,${fixed})`)
    const plan=await d1Plan(client,manifest),staged=await d1StartAndStage(client,manifest,plan,'47'),publish=await preparePublishContentImportD1(client as never,authorization,admin,staged.id,command(plan,staged,'taxonomy-removal:publish'))
    await expect(client.batch(publish.items)).resolves.toBeDefined()
    expect(await d1Count(client,'content_terms')).toBe(1)
  },30_000)

  it('reverses a new D1 type without retaining pre-existing terms from its taxonomy',async()=>{
    const {client}=await d1Fixture(),withTopic=await budgetBundle(0,0),manifest=JSON.parse(JSON.stringify({...withTopic,terms:[],entries:[],revisions:[]})) as ContentExportBundle
    await client.execute(sql`INSERT INTO content_terms (id,taxonomy,slug,name,parent_id,depth,created_at) VALUES (${uuidFor(202)},'topic','existing','Existing',NULL,0,${fixed})`)
    const plan=await d1Plan(client,manifest),staged=await d1StartAndStage(client,manifest,plan,'48'),publish=await preparePublishContentImportD1(client as never,authorization,admin,staged.id,command(plan,staged,'taxonomy-new:publish'))
    await client.batch(publish.items)
    const reversePlan=await planPublishedContentImportReverseD1(client as never,authorization,admin,publish.result.id,{scope:plan.scope,requiredAuthority:plan.requiredAuthority,expectedPolicyVersion:plan.authorizationPolicyVersion}),reverseCommand={...command(plan,publish.result,'taxonomy-new:reverse'),expectedReversePlanHash:reversePlan.reversePlanHash,expectedPublishedCorpusVersion:reversePlan.publishedCorpusVersion},reverse=await prepareReversePublishedContentImportD1(client as never,authorization,admin,reversePlan,reverseCommand)
    await expect(client.batch(reverse.items)).resolves.toBeDefined()
    expect(await d1Count(client,'content_terms')).toBe(1);expect(await d1Count(client,'content_type_definitions')).toBe(0)
  },30_000)

  it('parses bounded bytes and rejects password material or incomplete definition dependencies',async()=>{const manifest=await bundle(),bytes=new TextEncoder().encode(JSON.stringify(manifest));await expect(parseContentImport(bytes,limits)).resolves.toEqual(manifest);const hostile={...manifest,entries:[{...(manifest.entries[0] as Record<string,unknown>),passwordHash:'secret'}]};await expect(parseContentImport(new TextEncoder().encode(JSON.stringify(hostile)),limits)).rejects.toMatchObject({code:'validation'});await expect(parseContentImport(new TextEncoder().encode(JSON.stringify({...manifest,statuses:[]})),limits)).rejects.toMatchObject({code:'validation'});await expect(parseContentImport(bytes,{...limits,maxBytes:bytes.byteLength-1})).rejects.toMatchObject({code:'limit'})})

  it('keeps resumed batches invisible, publishes exactly, replays, and reverses to the original corpus',async()=>{
    const {pg,manifest,journal,plan,session:start}=await prepare(),staged=await stageAll(pg,manifest,journal,plan,start)
    expect(staged.state).toBe('staged')
    expect((await pg.db.transaction((tx)=>tx.execute<{count:number}>(sql`SELECT COUNT(*)::int AS count FROM content_entries`)))[0]).toMatchObject({count:0})
    expect((await pg.db.transaction((tx)=>tx.execute<{count:number}>(sql`SELECT COUNT(*)::int AS count FROM content_type_definitions`)))[0]).toMatchObject({count:0})
    const predicted=await pg.db.transaction((tx)=>predictPublishedContentImportCorpus(tx,staged)),publishCommand=command(plan,staged,'publish:1'),published=await pg.db.transaction((tx)=>publishContentImport(tx,journal,authorization,effects,admin,staged.id,publishCommand)),replay=await pg.db.transaction((tx)=>publishContentImport(tx,journal,authorization,effects,admin,staged.id,publishCommand))
    expect(replay).toEqual(published);expect(published.state).toBe('published');expect(published.publishedCorpusVersion).toBe(predicted);expect(published.publishedCorpusVersion).toMatch(/^[0-9a-f]{64}$/)
    expect((await pg.db.transaction((tx)=>tx.execute<{type:string;status:string;hostSessionId:string|null}>(sql`SELECT type,status,host_session_id AS "hostSessionId" FROM content_entries WHERE id=${entryId}`)))[0]).toMatchObject({type:'book',status:'draft',hostSessionId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'})
    expect((await pg.db.transaction((tx)=>tx.execute<{origin:string;hostSessionId:string|null}>(sql`SELECT origin,host_session_id AS "hostSessionId" FROM content_type_definitions WHERE key='book'`)))[0]).toMatchObject({origin:'import',hostSessionId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'})
    expect((await pg.db.transaction((tx)=>tx.execute<{hostSessionId:string|null}>(sql`SELECT host_session_id AS "hostSessionId" FROM content_revisions WHERE id=${revisionId}`)))[0]).toMatchObject({hostSessionId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'})
    const reversePlan=await pg.db.transaction((tx)=>planPublishedContentImportReverse(tx,journal,authorization,admin,published.id,{scope:plan.scope,requiredAuthority:plan.requiredAuthority,expectedPolicyVersion:plan.authorizationPolicyVersion})),reverseCommand={...command(plan,published,'reverse:1'),expectedReversePlanHash:reversePlan.reversePlanHash,expectedPublishedCorpusVersion:reversePlan.publishedCorpusVersion},reversed=await pg.db.transaction((tx)=>reversePublishedContentImport(tx,journal,authorization,effects,admin,reversePlan,reverseCommand))
    expect(reversed.state).toBe('reversed');expect((await pg.db.transaction((tx)=>tx.execute<{count:number}>(sql`SELECT COUNT(*)::int AS count FROM content_entries`)))[0]).toMatchObject({count:0});expect((await pg.db.transaction((tx)=>tx.execute<{count:number}>(sql`SELECT COUNT(*)::int AS count FROM content_type_definitions`)))[0]).toMatchObject({count:0});expect((await pg.db.transaction((tx)=>tx.execute<{count:number}>(sql`SELECT COUNT(*)::int AS count FROM content_definition_versions`)))[0]).toMatchObject({count:0})
  })

  it('reuses the guarded current and immutable before-images for five installed statuses', async () => {
    const { client } = await d1Fixture(true)
    const base = await bundle()
    const statusKeys = ['draft', 'pending', 'published', 'future', 'private']
    const retainedSession = '11111111-1111-4111-8111-111111111112'
    const statuses = await Promise.all(statusKeys.map(async key => {
      const definition = normalizeContentStatusDefinition({ ...draftStatus(), key, label: key === 'draft' ? 'Draft' : key })
      const canonicalHash = await canonicalContentMigrationHash(definition)
      await client.execute(sql`INSERT INTO content_status_definitions
        (key, origin, version, active, current_revision, canonical_hash, definition, host_session_id, created_at, updated_at)
        VALUES (${key}, 'db', 1, 1, 1, ${canonicalHash}, ${JSON.stringify(definition)}, ${retainedSession}, ${fixed}, ${fixed})`)
      await client.execute(sql`INSERT INTO content_definition_versions
        (definition_kind, definition_key, revision, canonical_hash, definition, origin, host_session_id, created_at)
        VALUES ('status', ${key}, 1, ${canonicalHash}, ${JSON.stringify(definition)}, 'db', ${retainedSession}, ${fixed})`)
      return { key, origin: 'db', version: 1, revision: 1, active: true, canonicalHash, definition,
        versions: [{ revision: 1, canonicalHash, definition, origin: 'db', createdAt: fixed }] }
    }))
    const source = JSON.parse(JSON.stringify({ ...base, statuses })) as ContentExportBundle
    const plan = await d1Plan(client, source)
    const start = await prepareStartContentImportD1(client, authorization, admin, source, {
      plan, staging: { hostSessionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa92', visibility: 'hiddenUntilPublish' },
      operationId: 'reuse-statuses:start',
    })
    await client.batch(start.items)
    const type = await prepareResumeContentImportD1(client, authorization, admin, source, start.result.id,
      command(plan, start.result, 'reuse-statuses:type'))
    await client.batch(type.items)
    expect(type.result.nextSection).toBe('status')

    let reads = 0
    const input = command(plan, type.result, 'reuse-statuses:resume')
    const prepared = await prepareResumeContentImportD1({
      async execute(query) { reads++; return client.execute(query) },
      prepare: client.prepare,
    }, authorization, admin, source, type.result.id, input)
    expect(reads).toBe(6)
    expect(prepared.items).toHaveLength(9)
    await client.execute(sql`UPDATE content_status_definitions SET updated_at = '2026-09-01T00:00:00.000Z' WHERE key = 'draft'`)
    await expect(client.batch(prepared.items)).rejects.toSatisfy(isD1BatchError)
    await client.execute(sql`UPDATE content_status_definitions SET updated_at = ${fixed} WHERE key = 'draft'`)
    await client.execute(sql`UPDATE content_status_definitions SET active = 0 WHERE key = 'draft'`)
    await expect(client.batch(prepared.items)).rejects.toSatisfy(isD1BatchError)
    expect(await client.execute(sql`SELECT version, next_section AS section FROM content_import_journal WHERE import_id = ${type.result.id}`))
      .toEqual([{ version: 1, section: 'status' }])
    await client.execute(sql`UPDATE content_status_definitions SET active = 1 WHERE key = 'draft'`)
    await client.batch(prepared.items)
    const [journal] = await client.execute<{ payload: string }>(sql`SELECT payload FROM content_import_journal WHERE import_id = ${type.result.id}`)
    const retained = JSON.parse(journal!.payload).batches[1].beforeImage.mutations
    expect(retained).toHaveLength(5)
    expect(retained).toEqual(expect.arrayContaining(statusKeys.map(key => expect.objectContaining({
      kind: 'status', destKey: key, action: 'preserve',
      before: {
        current: expect.objectContaining({ key, hostSessionId: retainedSession, createdAt: fixed, updatedAt: fixed }),
        versions: [expect.objectContaining({ key, hostSessionId: retainedSession, createdAt: fixed, revision: 1 })],
      },
    }))))
    const replay = await prepareResumeContentImportD1(client, authorization, admin, source, type.result.id, input)
    expect(replay.result).toEqual(prepared.result)
    await client.batch(replay.items)
  })

  it('preserves inactive status registry state on publication',async()=>{
    const pg=await fixture(),base=await bundle(),manifest=JSON.parse(JSON.stringify({...base,statuses:base.statuses.map((raw)=>({...raw as Record<string,unknown>,active:false})),entries:[],revisions:[]})) as ContentExportBundle,journal=createDbContentImportJournal(),plan=await pg.db.transaction((tx)=>planContentImport(tx,authorization,admin,manifest,{scope:{tenantKey:'tenant-1',typeKeys:['book']},conflictPolicy:'mappedReplacement'}))
    expect(plan.conflicts).toEqual([])
    let session=await pg.db.transaction((tx)=>startContentImport(tx,journal,authorization,admin,manifest,{plan,staging:{hostSessionId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',visibility:'hiddenUntilPublish'},operationId:'inactive:start'}))
    session=await stageAll(pg,manifest,journal,plan,session)
    session=await pg.db.transaction((tx)=>publishContentImport(tx,journal,authorization,effects,admin,session.id,command(plan,session,'inactive:publish')))
    expect(session.state).toBe('published')
    expect((await pg.db.transaction((tx)=>tx.execute<{active:boolean|number}>(sql`SELECT active FROM content_status_definitions WHERE key='draft'`)))[0]).toMatchObject({active:false})
  })

  it('round-trips a full revision and restores its previous metadata on reversal', async () => {
    const { pg, manifest: initial, journal, plan: initialPlan, session: initialSession } = await prepare()
    const stagedInitial = await stageAll(pg, initial, journal, initialPlan, initialSession)
    await pg.db.transaction((tx) => publishContentImport(tx, journal, authorization, effects, admin,
      stagedInitial.id, command(initialPlan, stagedInitial, 'initial:publish')))
    const before = { title: 'Prior revision', passwordProtected: true }
    await pg.db.execute(sql`UPDATE content_revisions SET snapshot = ${JSON.stringify(before)} WHERE id = ${revisionId}`)
    const after = { title: 'Replacement revision', passwordProtected: false }
    const incoming = { ...initial, revisions: [{ ...(initial.revisions[0] as Record<string, unknown>), snapshot: after }] }
    const manifest = await parseContentImport(new TextEncoder().encode(JSON.stringify(incoming)), limits)
    const planImport = () => pg.db.transaction((tx) => planContentImport(tx, authorization, admin, manifest,
      { scope: initialPlan.scope, conflictPolicy: 'mappedReplacement' }))
    const mappedId = (await planImport()).mappings[`revision:${revisionId}`]
    expect(mappedId).toBeDefined()
    expect(mappedId).not.toBe(revisionId)
    await pg.db.execute(sql`INSERT INTO content_revisions (id, entry_id, title, body, slug, type, term_ids, snapshot, editor, created_at)
      SELECT ${mappedId}, entry_id, title, body, slug, type, term_ids, snapshot, editor, created_at
      FROM content_revisions WHERE id = ${revisionId}`)
    const plan = await planImport()
    expect(plan.conflicts).toEqual([])
    const start = await pg.db.transaction((tx) => startContentImport(tx, journal, authorization, admin, manifest, {
      plan, staging: { hostSessionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa20', visibility: 'hiddenUntilPublish' },
      operationId: 'revision-metadata:start',
    }))
    let staged = start
    for (let step = 1; staged.state !== 'staged' && step <= 10; step++) {
      const current = staged
      staged = await pg.db.transaction((tx) => resumeContentImport(tx, journal, authorization, admin, manifest,
        current.id, command(plan, current, `revision-metadata:resume:${step}`)))
    }
    const published = await pg.db.transaction((tx) => publishContentImport(tx, journal, authorization, effects, admin,
      staged.id, command(plan, staged, 'revision-metadata:publish')))
    const readRevision = async (id: string | undefined) => firstRow<{ id: string; seq: number; snapshot: unknown }>(
      await pg.db.execute(sql`SELECT id, seq::int AS seq, snapshot FROM content_revisions WHERE id = ${id}`))
    expect(await readRevision(revisionId)).toEqual({ id: revisionId, seq: 1, snapshot: before })
    expect(await readRevision(mappedId)).toEqual({ id: mappedId, seq: 2, snapshot: after })
    const reversePlan = await pg.db.transaction((tx) => planPublishedContentImportReverse(tx, journal, authorization,
      admin, published.id, { scope: plan.scope, requiredAuthority: plan.requiredAuthority, expectedPolicyVersion: plan.authorizationPolicyVersion }))
    await pg.db.transaction((tx) => reversePublishedContentImport(tx, journal, authorization, effects, admin,
      reversePlan, { ...command(plan, published, 'revision-metadata:reverse'),
        expectedReversePlanHash: reversePlan.reversePlanHash, expectedPublishedCorpusVersion: reversePlan.publishedCorpusVersion }))
    expect(await readRevision(mappedId)).toEqual({ id: mappedId, seq: 2, snapshot: before })
  })

  it('shadows a definitions-only mapped replacement without overwriting a code-owned type',async()=>{
    const pg=await fixture(),base=await bundle(),codeType=normalizeContentTypeDefinition({...bookType(),statusKeys:['draft'],description:'Code-owned definition'}),codeHash=await canonicalContentMigrationHash(codeType),sourceType=normalizeContentTypeDefinition({...bookType(),statusKeys:['draft'],description:'Imported shadow definition'}),sourceHash=await canonicalContentMigrationHash(sourceType),manifest=JSON.parse(JSON.stringify({...base,types:[{key:'book',origin:'db',version:1,revision:1,active:true,canonicalHash:sourceHash,definition:sourceType,versions:[{revision:1,canonicalHash:sourceHash,definition:sourceType,origin:'db',createdAt:fixed}]}],entries:[],revisions:[]})) as ContentExportBundle,now=fixed
    await pg.db.execute(sql`INSERT INTO content_type_definitions (key,origin,version,active,current_revision,canonical_hash,definition,created_at,updated_at) VALUES ('book','code',1,true,1,${codeHash},${JSON.stringify(codeType)},${now},${now})`)
    await pg.db.execute(sql`INSERT INTO content_definition_versions (definition_kind,definition_key,revision,canonical_hash,definition,origin,created_at) VALUES ('type','book',1,${codeHash},${JSON.stringify(codeType)},'code',${now})`)
    const journal=createDbContentImportJournal(),plan=await pg.db.transaction((tx)=>planContentImport(tx,authorization,admin,manifest,{scope:{tenantKey:'tenant-1',typeKeys:['book']},conflictPolicy:'mappedReplacement'}))
    expect(plan.conflicts).toEqual([])
    let session=await pg.db.transaction((tx)=>startContentImport(tx,journal,authorization,admin,manifest,{plan,staging:{hostSessionId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3',visibility:'hiddenUntilPublish'},operationId:'shadow:start'}))
    session=await stageAll(pg,manifest,journal,plan,session)
    session=await pg.db.transaction((tx)=>publishContentImport(tx,journal,authorization,effects,admin,session.id,command(plan,session,'shadow:publish')))
    expect(session.state).toBe('published')
    expect((await pg.db.transaction((tx)=>tx.execute<{origin:string;canonicalHash:string;shadowedDbVersion:number|null}>(sql`SELECT origin,canonical_hash AS "canonicalHash",shadowed_db_version AS "shadowedDbVersion" FROM content_type_definitions WHERE key='book'`)))[0]).toMatchObject({origin:'code',canonicalHash:codeHash,shadowedDbVersion:2})
    expect((await pg.db.transaction((tx)=>tx.execute<{revision:number;canonicalHash:string;origin:string;hostSessionId:string|null}>(sql`SELECT revision,canonical_hash AS "canonicalHash",origin,host_session_id AS "hostSessionId" FROM content_definition_versions WHERE definition_kind='type' AND definition_key='book' AND revision=2`)))[0]).toMatchObject({revision:2,canonicalHash:sourceHash,origin:'import',hostSessionId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3'})
  })

  it('preserve leaves an existing definition and its immutable history unchanged',async()=>{
    const pg=await fixture(),base=await bundle(),destType=normalizeContentTypeDefinition({...bookType(),statusKeys:['draft'],taxonomies:[]}),destHash=await canonicalContentMigrationHash(destType),sourceType=destType,sourceHash=destHash,statusRaw=base.statuses[0] as Record<string,unknown>,statusDefinition=statusRaw.definition as ContentStatusDefinition,statusHash=String(statusRaw.canonicalHash)
    const manifest=JSON.parse(JSON.stringify({...base,types:[{key:'book',origin:'db',version:2,revision:2,active:true,canonicalHash:sourceHash,definition:sourceType,versions:[{revision:1,canonicalHash:destHash,definition:destType,origin:'db',createdAt:fixed},{revision:2,canonicalHash:sourceHash,definition:sourceType,origin:'db',createdAt:fixed}]}],entries:[],revisions:[]})) as ContentExportBundle
    await pg.db.execute(sql`INSERT INTO content_type_definitions (key,origin,version,active,current_revision,canonical_hash,definition,created_at,updated_at) VALUES ('book','db',1,true,1,${destHash},${JSON.stringify(destType)},${fixed},${fixed})`)
    await pg.db.execute(sql`INSERT INTO content_definition_versions (definition_kind,definition_key,revision,canonical_hash,definition,origin,created_at) VALUES ('type','book',1,${destHash},${JSON.stringify(destType)},'db',${fixed})`)
    await pg.db.execute(sql`INSERT INTO content_status_definitions (key,origin,version,active,current_revision,canonical_hash,definition,created_at,updated_at) VALUES ('draft','db',1,true,1,${statusHash},${JSON.stringify(statusDefinition)},${fixed},${fixed})`)
    await pg.db.execute(sql`INSERT INTO content_definition_versions (definition_kind,definition_key,revision,canonical_hash,definition,origin,created_at) VALUES ('status','draft',1,${statusHash},${JSON.stringify(statusDefinition)},'db',${fixed})`)
    const journal=createDbContentImportJournal(),plan=await pg.db.transaction((tx)=>planContentImport(tx,authorization,admin,manifest,{scope:{tenantKey:'tenant-1',typeKeys:['book']},conflictPolicy:'preserve'}));expect(plan.conflicts).toEqual([])
    let session=await pg.db.transaction((tx)=>startContentImport(tx,journal,authorization,admin,manifest,{plan,staging:{hostSessionId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4',visibility:'hiddenUntilPublish'},operationId:'preserve:start'}));session=await stageAll(pg,manifest,journal,plan,session);session=await pg.db.transaction((tx)=>publishContentImport(tx,journal,authorization,effects,admin,session.id,command(plan,session,'preserve:publish')));expect(session.state).toBe('published')
    expect((await pg.db.transaction((tx)=>tx.execute<{version:number;currentRevision:number;canonicalHash:string;hostSessionId:string|null}>(sql`SELECT version,current_revision AS "currentRevision",canonical_hash AS "canonicalHash",host_session_id AS "hostSessionId" FROM content_type_definitions WHERE key='book'`)))[0]).toMatchObject({version:1,currentRevision:1,canonicalHash:destHash,hostSessionId:null})
    expect((await pg.db.transaction((tx)=>tx.execute<{count:number}>(sql`SELECT COUNT(*)::int AS count FROM content_definition_versions WHERE definition_kind='type' AND definition_key='book'`)))[0]).toMatchObject({count:1})
    expect((await pg.db.transaction((tx)=>tx.execute<{count:number}>(sql`SELECT COUNT(*)::int AS count FROM content_definition_versions WHERE definition_kind='type' AND definition_key='book' AND revision=2`)))[0]).toMatchObject({count:0})
  })

  it('rejects reuse of a shared host session under a different start operation with a typed conflict',async()=>{const {pg,manifest,journal,plan,session}=await prepare();await expect(pg.db.transaction((tx)=>startContentImport(tx,journal,authorization,admin,manifest,{plan,staging:session.staging,operationId:'start:other-operation'}))).rejects.toMatchObject({code:'conflict'});expect((await pg.db.transaction((tx)=>tx.execute<{count:number}>(sql`SELECT COUNT(*)::int AS count FROM content_import_journal WHERE import_id=${session.id}`)))[0]).toMatchObject({count:1})})

  it('rolls back journal-only staging without exposing canonical rows',async()=>{const {pg,manifest,journal,plan,session}=await prepare(),resumed=await pg.db.transaction((tx)=>resumeContentImport(tx,journal,authorization,admin,manifest,session.id,command(plan,session,'rollback:resume'))),rolled=await pg.db.transaction((tx)=>rollbackContentImport(tx,journal,authorization,effects,admin,resumed.id,command(plan,resumed,'rollback:apply')));expect(rolled.state).toBe('rolledBack');expect((await pg.db.transaction((tx)=>tx.execute<{count:number}>(sql`SELECT COUNT(*)::int AS count FROM content_entries`)))[0]).toMatchObject({count:0});expect((await pg.db.transaction((tx)=>tx.execute<{count:number}>(sql`SELECT COUNT(*)::int AS count FROM content_type_definitions`)))[0]).toMatchObject({count:0})})

  it('waits for a change of a status that is under way, and does not publish on top of it',async()=>{
    const pg=await fixture(),manifest=await bundle(),journal=createDbContentImportJournal()
    await pg.db.execute(sql`INSERT INTO content_status_definitions (key,origin,version,active,current_revision,canonical_hash,definition,created_at,updated_at) VALUES ('old','db',1,true,1,${'a'.repeat(64)},'{}',${fixed},${fixed})`)
    const plan=await pg.db.transaction((tx)=>planContentImport(tx,authorization,admin,manifest,{scope:{tenantKey:'tenant-1',typeKeys:['book']},conflictPolicy:'mappedReplacement'}))
    const start=await pg.db.transaction((tx)=>startContentImport(tx,journal,authorization,admin,manifest,{plan,staging:{hostSessionId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaab1',visibility:'hiddenUntilPublish'},operationId:'status:start'}))
    const staged=await stageAll(pg,manifest,journal,plan,start)
    let changed!:()=>void,commit!:()=>void
    const isChanged=new Promise<void>((resolve)=>{changed=resolve}),mayCommit=new Promise<void>((resolve)=>{commit=resolve})
    const change=pg.dbB.transaction(async(tx)=>{await tx.execute(sql`UPDATE content_status_definitions SET version=2,current_revision=2 WHERE key='old'`);changed();await mayCommit})
    await isChanged
    const publish=pg.db.transaction((tx)=>publishContentImport(tx,journal,authorization,effects,admin,staged.id,command(plan,staged,'status:publish')))
    publish.catch(()=>{})
    await new Promise((resolve)=>{setTimeout(resolve,300)})
    commit();await change
    await expect(publish).rejects.toMatchObject({code:'stale-plan'})
    expect(firstRow<{count:number}>(await pg.db.execute(sql`SELECT COUNT(*)::int AS count FROM content_entries`))).toMatchObject({count:0})
  })

  it('allows exactly one resume claimant at one journal coordinate',async()=>{const {pg,manifest,journal,plan,session}=await prepare(),results=await Promise.allSettled([pg.db.transaction((tx)=>resumeContentImport(tx,journal,authorization,admin,manifest,session.id,command(plan,session,'race:resume:a'))),pg.dbB.transaction((tx)=>resumeContentImport(tx,journal,authorization,admin,manifest,session.id,command(plan,session,'race:resume:b')))]);oneWinner(results)})

  it('allows resume rather than an invalid publish to commit at a non-staged coordinate',async()=>{const {pg,manifest,journal,plan,session}=await prepare(),results=await Promise.allSettled([pg.db.transaction((tx)=>resumeContentImport(tx,journal,authorization,admin,manifest,session.id,command(plan,session,'race:resume:publish:resume'))),pg.dbB.transaction((tx)=>publishContentImport(tx,journal,authorization,effects,admin,session.id,command(plan,session,'race:resume:publish:publish')))]);oneWinner(results);expect(results.some((result)=>result.status==='fulfilled'&&result.value.state==='applying')).toBe(true)})

  it('allows exactly one rollback/resume claimant at one journal coordinate',async()=>{const {pg,manifest,journal,plan,session}=await prepare(),results=await Promise.allSettled([pg.db.transaction((tx)=>resumeContentImport(tx,journal,authorization,admin,manifest,session.id,command(plan,session,'race:rollback:resume'))),pg.dbB.transaction((tx)=>rollbackContentImport(tx,journal,authorization,effects,admin,session.id,command(plan,session,'race:rollback:rollback')))]);oneWinner(results)})
})
