import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core'
import { isForbiddenTransferCredential } from './transfer-credentials.js'
import { d1AssertPreviousChanges, type D1BatchItem, type D1Client, type D1PreparedContribution } from '@openprim/db/sqlite/d1'
import type { Actor } from '@openprim/util/actor'
import { canonicalContentMigrationHash } from './canonical-hash.js'
import { normalizeContentTypeDefinition, type ContentTypeCapabilities, type ContentTypeDefinition } from './registry.js'
import { normalizeContentStatusDefinition, type ContentStatusDefinition } from './status.js'
import { lockContentDefinitions, saveAlong } from './rows.js'
import { assertActiveContentTransaction, type ContentSchema, type ContentSchemaValue, type ContentTransaction } from './schema.js'
import type { ContentOperationError } from './headless.js'
import type { ContentCapabilityAdapters } from './lifecycle.js'
import type { ContentMediaRef, Sanitize } from './model.js'

export interface ContentExportBundle { readonly version:1; readonly generatedAt:string; readonly types:readonly ContentSchemaValue[]; readonly statuses:readonly ContentSchemaValue[]; readonly taxonomies:readonly ContentSchemaValue[]; readonly terms:readonly ContentSchemaValue[]; readonly entries:readonly ContentSchemaValue[]; readonly revisions:readonly ContentSchemaValue[] }
export interface ContentImportLimits { readonly maxBytes:number;readonly maxDefinitions:number;readonly maxEntries:number;readonly maxRevisions:number;readonly batchSize:number }
/** Maximum bind parameters in one native D1 import statement. */
const CONTENT_IMPORT_D1_BIND_BUDGET = 100 as const
/** Keeps the JSON text of a list below the two megabytes that D1 takes as one value. */
const CONTENT_IMPORT_D1_LIST_SIZE = 10_000
const CONTENT_IMPORT_D1_VALUE_BYTES = 1_000_000
const d1Dialect = new SQLiteSyncDialect()
const d1Encoder = new TextEncoder()
/** Maximum statements one content-import contribution may add to a host-owned D1 batch. Cloudflare's strictest current Workers plan permits 50 D1 queries per invocation. */
export const CONTENT_IMPORT_D1_STATEMENT_BUDGET = 50 as const
export type ContentImportD1StatementBudget = typeof CONTENT_IMPORT_D1_STATEMENT_BUDGET
export type ContentImportConflictPolicy='reject'|'preserve'|'mappedReplacement'
export type ContentImportMappingNamespace='type'|'status'|'taxonomy'|'term'|'entry'|'revision'
export type ContentImportMappingKey=`${ContentImportMappingNamespace}:${string}`
export type ContentImportMappings=Readonly<Partial<Record<ContentImportMappingKey,string>>>
export type ContentImportCapabilityBranch=keyof ContentTypeCapabilities
export interface ContentImportRequiredAuthority {readonly typeKey:string;readonly branches:readonly ContentImportCapabilityBranch[]}
export interface ContentImportScope {readonly tenantKey:string;readonly typeKeys:readonly string[]}
export interface ContentImportPlan { readonly planHash:string;readonly manifestHash:string;readonly destinationCorpusVersion:string;readonly authorizationPolicyVersion:string;readonly scope:ContentImportScope;readonly conflictPolicy:ContentImportConflictPolicy;readonly requiredAuthority:readonly ContentImportRequiredAuthority[];readonly counts:Readonly<Record<string,number>>;readonly mappings:ContentImportMappings;readonly conflicts:readonly ContentOperationError[];readonly estimatedBytes:number }
export interface ContentImportStaging {readonly hostSessionId:string;readonly visibility:'hiddenUntilPublish'}
export type ContentImportSection=ContentImportMappingNamespace
export interface ContentImportSession { readonly id:string;readonly planHash:string;readonly manifestHash:string;readonly state:'validated'|'applying'|'staged'|'published'|'failed'|'rolledBack'|'reversing'|'reversed';readonly staging:ContentImportStaging;readonly scope:ContentImportScope;readonly conflictPolicy:ContentImportConflictPolicy;readonly requiredAuthority:readonly ContentImportRequiredAuthority[];readonly authorizationPolicyVersion:string;readonly destinationCorpusVersion:string;readonly publishedCorpusVersion?:string;readonly mappings:ContentImportMappings;readonly appliedBatches:number;readonly journalVersion:string;readonly nextSection:ContentImportSection|null;readonly nextOffset:number }
export interface ContentImportAuthorizationInput {readonly scope:ContentImportScope;readonly requiredAuthority:readonly ContentImportRequiredAuthority[];readonly expectedPolicyVersion?:string}
/** Read capability supplied to import authorization and D1 preparation. It deliberately carries no transaction identity. */
export interface ContentImportReadDb {execute(query:SQLWrapper):Promise<unknown>}
/** Read-and-prepare capability for native D1 import planning. It cannot submit a batch. */
export interface ContentImportD1PreparationDb extends ContentImportReadDb {prepare<Row=unknown>(query:SQLWrapper):D1BatchItem<Row>}
export interface ContentImportAuthorization {assert(db:ContentImportReadDb,actor:Actor,action:'plan'|'start'|ContentImportCommandKind,input:ContentImportAuthorizationInput):Promise<{policyVersion:string}>}
export type ContentImportCommandKind='resume'|'publish'|'rollback'|'reversePublished'
export type ContentImportCommandClaim={kind:'new';session?:ContentImportSession}|{kind:'replay';session:ContentImportSession}|{kind:'conflict'}
export interface ContentImportCommand { readonly operationId:string;readonly expectedPlanHash:string;readonly expectedManifestHash:string;readonly scope:ContentImportScope;readonly requiredAuthority:readonly ContentImportRequiredAuthority[];readonly expectedAuthorizationPolicyVersion:string;readonly expectedJournalVersion:string;readonly expectedSection:ContentImportSession['nextSection'];readonly expectedOffset:number }
export interface ContentImportJournal {
  claimStart(tx:ContentTransaction,actor:Actor,authorizationInput:ContentImportAuthorizationInput,authorization:ContentImportAuthorization,operationId:string,canonicalStartHash:string):Promise<ContentImportCommandClaim>
  create(plan:ContentImportPlan,staging:ContentImportStaging,actor:Actor,operationId:string,tx:ContentTransaction):Promise<ContentImportSession>
  claimCommand(tx:ContentTransaction,sessionId:string,actor:Actor,kind:ContentImportCommandKind,command:ContentImportCommand,canonicalCommandHash:string,authorization:ContentImportAuthorization):Promise<ContentImportCommandClaim>
  get(tx:ContentTransaction,sessionId:string,actor:Actor):Promise<ContentImportSession>
  recordBatch(sessionId:string,batch:number,beforeImage:ContentSchemaValue,tx:ContentTransaction):Promise<void>
  readBatchesReverse(tx:ContentTransaction,sessionId:string,expectedPlanHash:string,expectedManifestHash:string):Promise<readonly {batch:number;beforeImage:ContentSchemaValue}[]>
  transition(sessionId:string,from:ContentImportSession['state'],to:ContentImportSession['state'],tx:ContentTransaction):Promise<void>
  completeCommand(tx:ContentTransaction,sessionId:string,kind:ContentImportCommandKind,command:ContentImportCommand,canonicalCommandHash:string,result:ContentImportSession):Promise<void>
}
export interface ContentImportLifecycleEvent {readonly id:string;readonly version:1;readonly kind:'published'|'rolledBack'|'reversed';readonly operationId:string;readonly sessionId:string;readonly planHash:string;readonly manifestHash:string;readonly userId:string;readonly scope:ContentImportScope;readonly authorizationPolicyVersion:string;readonly affectedCounts:Readonly<Record<string,number>>}
export interface ContentImportD1TerminalContribution extends D1PreparedContribution<ContentImportSession> { readonly affectedCounts?: Readonly<Record<string,number>> }
/** Exact package-owned cost of preparing and submitting staged rollback at one durable coordinate. */
export interface ContentImportD1RollbackEstimate { readonly preflightQueries:number;readonly contributionItems:number;readonly coordinateHash:string }
/** Hears when an import is published, rolled back or reversed. The queries it returns are saved together with it, or not at all. */
export type OnContentImportChange = (event:ContentImportLifecycleEvent) => readonly SQLWrapper[]
export interface ContentPublishedReversePlan {readonly reversePlanHash:string;readonly sessionId:string;readonly originalPlanHash:string;readonly manifestHash:string;readonly publishedCorpusVersion:string;readonly beforeImageHash:string;readonly affectedCounts:Readonly<Record<string,number>>;readonly scope:ContentImportScope;readonly requiredAuthority:readonly ContentImportRequiredAuthority[];readonly authorizationPolicyVersion:string}
export interface ContentPublishedReverseCommand extends ContentImportCommand {readonly expectedReversePlanHash:string;readonly expectedPublishedCorpusVersion:string}
export type ContentImportErrorCode='validation'|'authorization'|'conflict'|'stale-plan'|'stale-journal'|'integrity'|'limit'
const FOR_VISITORS:Partial<Record<ContentImportErrorCode,{code:string;status:number}>>={validation:{code:'CONTENT_IMPORT_INVALID',status:422},limit:{code:'CONTENT_IMPORT_TOO_BIG',status:413},authorization:{code:'CONTENT_FORBIDDEN',status:403},conflict:{code:'CONTENT_IMPORT_CONFLICT',status:409},'stale-plan':{code:'CONTENT_CHANGED',status:409},'stale-journal':{code:'CONTENT_CHANGED',status:409}}
export class ContentImportError extends Error {get publicError(){return FOR_VISITORS[this.code]??null};override readonly name='ContentImportError';constructor(readonly code:ContentImportErrorCode,readonly detail:string,readonly field?:string){super(`content import ${code}: ${detail}${field?` (${field})`:''}`)}}
const fail=(code:ContentImportErrorCode,detail:string,field?:string):never=>{throw new ContentImportError(code,detail,field)}
function required<T>(value:T,code:ContentImportErrorCode,detail:string):Exclude<T,undefined>{if(value===undefined)fail(code,detail);return value as Exclude<T,undefined>}

const ALL_BRANCHES=Object.freeze(['manageType','migrateAll','manageTerms','create','read','readPrivate','readProtected','editOwn','editOthers','editPrivate','editPublished','publish','deleteOwn','deleteOthers','deletePrivate','deletePublished'] satisfies readonly ContentImportCapabilityBranch[])
const UUID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const KEY_RE=/^[a-z][a-z0-9_-]*$/
function boundedString(value:unknown,field:string,max=4096):string{if(typeof value!=='string')fail('validation','must be a string',field);const normalized=(value as string).trim();if(!normalized||normalized.length>max)fail('validation',`must contain 1..${max} characters`,field);return normalized}
function plain(value:unknown,field:string):Record<string,unknown>{if(typeof value!=='object'||value===null||Array.isArray(value)||Object.getPrototypeOf(value)!==Object.prototype)fail('validation','must be a plain object',field);return value as Record<string,unknown>}
function array(value:unknown,field:string,max:number):unknown[]{if(!Array.isArray(value)||value.length>max)fail('limit',`must be an array with at most ${max} items`,field);return value as unknown[]}
function positive(value:unknown,field:string):number{if(typeof value!=='number'||!Number.isSafeInteger(value)||value<1)fail('validation','must be a positive safe integer',field);return value as number}
function nonnegative(value:unknown,field:string):number{if(typeof value!=='number'||!Number.isSafeInteger(value)||value<0)fail('validation','must be a non-negative safe integer',field);return value as number}
function iso(value:unknown,field:string):string{const raw=boundedString(value,field,128),date=new Date(raw);if(Number.isNaN(date.getTime()))fail('validation','must be an ISO timestamp',field);const normalized=date.toISOString();if(raw!==normalized)fail('validation','must be a canonical ISO timestamp',field);return normalized}
function uuid(value:unknown,field:string):string{const raw=boundedString(value,field,128);if(!UUID_RE.test(raw))fail('validation','must be a UUID',field);return raw}
function key(value:unknown,field:string):string{const raw=boundedString(value,field,128);if(!KEY_RE.test(raw))fail('validation','must be a normalized key',field);return raw}
function schemaValue(value:unknown,field='value',depth=0):ContentSchemaValue{if(depth>32)fail('limit','exceeds maximum nested depth',field);if(value===null||typeof value==='string'||typeof value==='boolean')return value;if(value instanceof Date){if(Number.isNaN(value.getTime()))fail('validation','contains an invalid timestamp',field);return value.toISOString()}if(typeof value==='bigint')return value.toString();if(typeof value==='number'){if(!Number.isFinite(value))fail('validation','contains non-finite number',field);return value}if(Array.isArray(value))return Object.freeze(value.map((item,index)=>schemaValue(item,`${field}.${index}`,depth+1)));if(typeof value==='object'){if(Object.getPrototypeOf(value)!==Object.prototype)fail('validation','contains a non-plain object',field);const out:Record<string,ContentSchemaValue>={};for(const [name,child] of Object.entries(value as Record<string,unknown>)){if(isForbiddenTransferCredential(name, child))fail('validation','password/credential material is forbidden',`${field}.${name}`);if(child!==undefined)out[name]=schemaValue(child,`${field}.${name}`,depth+1)}return Object.freeze(out)}return fail('validation','contains unsupported value',field)}
function stableScope(scope:ContentImportScope):ContentImportScope{const tenantKey=boundedString(scope.tenantKey,'scope.tenantKey',256),typeKeys=[...new Set(scope.typeKeys.map((item,index)=>key(item,`scope.typeKeys.${index}`)))].sort();if(typeKeys.length===0||typeKeys.length>500)fail('validation','scope must contain 1..500 type keys','scope.typeKeys');return Object.freeze({tenantKey,typeKeys:Object.freeze(typeKeys)})}
function assertD1Scope(scope:ContentImportScope):ContentImportScope{const normalized=stableScope(scope);if(normalized.typeKeys.length>CONTENT_IMPORT_D1_BIND_BUDGET)fail('limit',`native D1 import scope requires ${normalized.typeKeys.length} bind parameters; maximum is ${CONTENT_IMPORT_D1_BIND_BUDGET}`,'scope.typeKeys');return normalized}
function sameScope(a:ContentImportScope,b:ContentImportScope):boolean{return a.tenantKey===b.tenantKey&&a.typeKeys.length===b.typeKeys.length&&a.typeKeys.every((value,index)=>value===b.typeKeys[index])}
function stableAuthority(input:readonly ContentImportRequiredAuthority[]):readonly ContentImportRequiredAuthority[]{const map=new Map<string,Set<ContentImportCapabilityBranch>>();for(const row of input){const typeKey=key(row.typeKey,'requiredAuthority.typeKey'),set=map.get(typeKey)??new Set<ContentImportCapabilityBranch>();for(const branch of row.branches){if(!ALL_BRANCHES.includes(branch))fail('validation','unknown capability branch','requiredAuthority.branches');set.add(branch)}map.set(typeKey,set)}return Object.freeze([...map].sort(([a],[b])=>a.localeCompare(b)).map(([typeKey,branches])=>Object.freeze({typeKey,branches:Object.freeze(ALL_BRANCHES.filter((branch)=>branches.has(branch)))})))}
function sameAuthority(a:readonly ContentImportRequiredAuthority[],b:readonly ContentImportRequiredAuthority[]):boolean{return JSON.stringify(stableAuthority(a))===JSON.stringify(stableAuthority(b))}
function principalScope(actor:Actor):string{return `${actor.tenantId??''}:${actor.userId}`}
function isUniqueViolation(error:unknown):boolean{let current:unknown=error;while(current){const code=(current as {code?:unknown}).code,message=current instanceof Error?current.message:String(current);if(code==='23505'||/unique constraint|duplicate key|content_lifecycle_journal_operation_uq/i.test(message))return true;current=current instanceof Error?(current as Error&{cause?:unknown}).cause:undefined}return false}
function rowJson(value:unknown):Record<string,unknown>{const parsed=typeof value==='string'?JSON.parse(value):value;if(typeof parsed!=='object'||parsed===null||Array.isArray(parsed))fail('integrity','stored journal payload is malformed');return parsed as Record<string,unknown>}
function rowsOf<Row extends Record<string,unknown>>(result:unknown):readonly Row[]{if(Array.isArray(result))return result as Row[];const rows=(result as {rows?:unknown})?.rows;if(Array.isArray(rows))return rows as Row[];return fail('integrity','database adapter returned invalid rows')}
async function execRows<Row extends Record<string,unknown>>(tx:{execute(query:SQLWrapper):Promise<unknown>},query:SQLWrapper):Promise<readonly Row[]>{return rowsOf<Row>(await tx.execute(query))}
/** D1 takes a hundred values per statement and fifty statements per request, so it gets a longer list as one JSON text. */
async function execRowsForList<Row extends Record<string,unknown>>(tx:{execute(query:SQLWrapper):Promise<unknown>},values:readonly string[],query:(list:SQLWrapper)=>SQLWrapper):Promise<readonly Row[]>{
  const asText='prepare' in tx&&values.length>CONTENT_IMPORT_D1_BIND_BUDGET,size=asText?CONTENT_IMPORT_D1_LIST_SIZE:CONTENT_IMPORT_D1_BIND_BUDGET,rows:Row[]=[]
  for(let offset=0;offset<values.length;offset+=size){
    const part=values.slice(offset,offset+size)
    for(const row of await execRows<Row>(tx,query(asText?sql`SELECT value FROM json_each(${JSON.stringify(part)})`:sqlList(part))))rows.push(row)
  }
  return rows
}

interface DefinitionVersionItem<T>{revision:number;canonicalHash:string;definition:T;origin:'code'|'db'|'import';createdAt:string}
interface TypeItem {key:string;origin:'code'|'db'|'import';version:number;revision:number;active:boolean;canonicalHash:string;definition:ContentTypeDefinition;versions:readonly DefinitionVersionItem<ContentTypeDefinition>[]}
interface StatusItem {key:string;origin:'code'|'db'|'import';version:number;revision:number;active:boolean;canonicalHash:string;definition:ContentStatusDefinition;versions:readonly DefinitionVersionItem<ContentStatusDefinition>[]}
interface TaxonomyItem {key:string;version:string}
interface TermItem {id:string;taxonomy:string;slug:string;name:string;parentId:string|null;depth:number;createdAt:string}
interface EntryItem {id:string;slug:string;type:string;title:string;body:string;status:string;visibility:'public'|'private'|'members';publishedAt:string|null;author:string;createdAt:string;updatedAt:string;parentId:string|null;menuOrder:number;templateKey:string|null;excerpt:string;featuredMedia:ContentMediaRef|null;commentStatus:'open'|'closed';pingStatus:'open'|'closed';sticky:boolean;format:string|null;deletedAt:string|null;lastEditedBy:string;typeDefinitionRevision:number;statusDefinitionRevision:number;termIds:readonly string[];passwordProtected?:true}
interface RevisionItem {id:string;entryId:string;seq:number;title:string;body:string;slug:string;type:string;termIds:readonly string[];snapshot?:ContentSchemaValue;editor:string;createdAt:string}
interface ParsedBundle {bundle:ContentExportBundle;types:readonly TypeItem[];statuses:readonly StatusItem[];taxonomies:readonly TaxonomyItem[];terms:readonly TermItem[];entries:readonly EntryItem[];revisions:readonly RevisionItem[];manifestHash:string}
function nullableString(value:unknown,field:string,max=4096):string|null{return value===null?null:boundedString(value,field,max)}
function parseDefinitionVersions<T>(value:unknown,field:string,keyValue:string,normalize:(definition:T)=>T):readonly DefinitionVersionItem<T>[] {const versions=array(value,field,1000).map((raw,index)=>{const item=plain(raw,`${field}.${index}`),definition=normalize(item.definition as T),origin=item.origin;if(origin!=='code'&&origin!=='db'&&origin!=='import')fail('validation','invalid origin',`${field}.${index}.origin`);if((definition as {key?:unknown}).key!==keyValue)fail('validation','definition version key mismatch',`${field}.${index}.definition.key`);return Object.freeze({revision:positive(item.revision,`${field}.${index}.revision`),canonicalHash:boundedString(item.canonicalHash,`${field}.${index}.canonicalHash`,128),definition,origin:origin as 'code'|'db'|'import',createdAt:iso(item.createdAt,`${field}.${index}.createdAt`)})});duplicates(versions,(item)=>String(item.revision),field);return Object.freeze(versions.sort((a,b)=>a.revision-b.revision))}
function parseType(raw:unknown,index:number):TypeItem{const item=plain(raw,`types.${index}`),definition=normalizeContentTypeDefinition(item.definition as ContentTypeDefinition),itemKey=key(item.key,`types.${index}.key`);if(definition.key!==itemKey)fail('validation','definition key mismatch',`types.${index}.definition.key`);const origin=item.origin;if(origin!=='code'&&origin!=='db'&&origin!=='import')fail('validation','invalid origin',`types.${index}.origin`);const versions=parseDefinitionVersions<ContentTypeDefinition>(item.versions,`types.${index}.versions`,itemKey,normalizeContentTypeDefinition);const active=Boolean(item.active);if(active!==definition.active)fail('validation','type active state differs from normalized definition',`types.${index}.active`);return Object.freeze({key:itemKey,origin:origin as TypeItem['origin'],version:positive(item.version,`types.${index}.version`),revision:positive(item.revision,`types.${index}.revision`),active,canonicalHash:boundedString(item.canonicalHash,`types.${index}.canonicalHash`,128),definition,versions})}
function parseStatus(raw:unknown,index:number):StatusItem{const item=plain(raw,`statuses.${index}`),definition=normalizeContentStatusDefinition(item.definition as ContentStatusDefinition),itemKey=key(item.key,`statuses.${index}.key`);if(definition.key!==itemKey)fail('validation','definition key mismatch',`statuses.${index}.definition.key`);const origin=item.origin;if(origin!=='code'&&origin!=='db'&&origin!=='import')fail('validation','invalid origin',`statuses.${index}.origin`);const versions=parseDefinitionVersions<ContentStatusDefinition>(item.versions,`statuses.${index}.versions`,itemKey,normalizeContentStatusDefinition);if(typeof item.active!=='boolean')fail('validation','status active must be boolean',`statuses.${index}.active`);return Object.freeze({key:itemKey,origin:origin as StatusItem['origin'],version:positive(item.version,`statuses.${index}.version`),revision:positive(item.revision,`statuses.${index}.revision`),active:item.active as boolean,canonicalHash:boundedString(item.canonicalHash,`statuses.${index}.canonicalHash`,128),definition,versions})}
function parseTaxonomy(raw:unknown,index:number):TaxonomyItem{const item=plain(raw,`taxonomies.${index}`);return Object.freeze({key:key(item.key,`taxonomies.${index}.key`),version:boundedString(item.version,`taxonomies.${index}.version`,128)})}
function parseTerm(raw:unknown,index:number):TermItem{const item=plain(raw,`terms.${index}`);return Object.freeze({id:uuid(item.id,`terms.${index}.id`),taxonomy:key(item.taxonomy,`terms.${index}.taxonomy`),slug:boundedString(item.slug,`terms.${index}.slug`,256),name:boundedString(item.name,`terms.${index}.name`,512),parentId:item.parentId===null?null:uuid(item.parentId,`terms.${index}.parentId`),depth:nonnegative(item.depth,`terms.${index}.depth`),createdAt:iso(item.createdAt,`terms.${index}.createdAt`)})}
function parseMediaRef(value:unknown,field:string):ContentMediaRef|null{
  if(value===null)return null
  const ref=plain(value,field)
  if(Object.keys(ref).some((name)=>name!=='id'&&name!=='kind'))fail('validation','contains unsupported media reference keys',field)
  return Object.freeze({id:boundedString(ref.id,`${field}.id`,256),...(ref.kind===undefined?{}:{kind:boundedString(ref.kind,`${field}.kind`,128)})})
}
function parseEntry(raw:unknown,index:number):EntryItem{const item=plain(raw,`entries.${index}`),visibility=item.visibility,commentStatus=item.commentStatus,pingStatus=item.pingStatus;if(visibility!=='public'&&visibility!=='private'&&visibility!=='members')fail('validation','invalid visibility',`entries.${index}.visibility`);if(commentStatus!=='open'&&commentStatus!=='closed')fail('validation','invalid comment status',`entries.${index}.commentStatus`);if(pingStatus!=='open'&&pingStatus!=='closed')fail('validation','invalid ping status',`entries.${index}.pingStatus`);if(typeof item.sticky!=='boolean')fail('validation','must be boolean',`entries.${index}.sticky`);if(item.passwordProtected!==undefined&&typeof item.passwordProtected!=='boolean')fail('validation','must be boolean',`entries.${index}.passwordProtected`);const termIds=array(item.termIds,`entries.${index}.termIds`,10000).map((value,i)=>uuid(value,`entries.${index}.termIds.${i}`));return Object.freeze({id:uuid(item.id,`entries.${index}.id`),slug:boundedString(item.slug,`entries.${index}.slug`,256),type:key(item.type,`entries.${index}.type`),title:typeof item.title==='string'&&item.title.length<=300?item.title:fail('validation','invalid title',`entries.${index}.title`),body:typeof item.body==='string'&&item.body.length<=2_000_000?item.body:fail('validation','invalid body',`entries.${index}.body`),status:key(item.status,`entries.${index}.status`),visibility:visibility as EntryItem['visibility'],publishedAt:item.publishedAt===null?null:iso(item.publishedAt,`entries.${index}.publishedAt`),author:boundedString(item.author,`entries.${index}.author`,512),createdAt:iso(item.createdAt,`entries.${index}.createdAt`),updatedAt:iso(item.updatedAt,`entries.${index}.updatedAt`),parentId:item.parentId===null?null:uuid(item.parentId,`entries.${index}.parentId`),menuOrder:nonnegative(item.menuOrder,`entries.${index}.menuOrder`),templateKey:nullableString(item.templateKey,`entries.${index}.templateKey`,256),excerpt:typeof item.excerpt==='string'&&item.excerpt.length<=100_000?item.excerpt:fail('validation','invalid excerpt',`entries.${index}.excerpt`),featuredMedia:parseMediaRef(item.featuredMedia,`entries.${index}.featuredMedia`),commentStatus:commentStatus as EntryItem['commentStatus'],pingStatus:pingStatus as EntryItem['pingStatus'],sticky:item.sticky as boolean,format:nullableString(item.format,`entries.${index}.format`,128),deletedAt:item.deletedAt===null?null:iso(item.deletedAt,`entries.${index}.deletedAt`),lastEditedBy:boundedString(item.lastEditedBy,`entries.${index}.lastEditedBy`,512),typeDefinitionRevision:positive(item.typeDefinitionRevision,`entries.${index}.typeDefinitionRevision`),statusDefinitionRevision:positive(item.statusDefinitionRevision,`entries.${index}.statusDefinitionRevision`),termIds:Object.freeze(termIds),...(item.passwordProtected?{passwordProtected:true as const}:{})})}
function parseRevision(raw:unknown,index:number):RevisionItem{const item=plain(raw,`revisions.${index}`),termIds=array(item.termIds,`revisions.${index}.termIds`,10000).map((value,i)=>uuid(value,`revisions.${index}.termIds.${i}`));return Object.freeze({id:uuid(item.id,`revisions.${index}.id`),entryId:uuid(item.entryId,`revisions.${index}.entryId`),seq:positive(item.seq,`revisions.${index}.seq`),title:typeof item.title==='string'?item.title:fail('validation','invalid title',`revisions.${index}.title`),body:typeof item.body==='string'?item.body:fail('validation','invalid body',`revisions.${index}.body`),slug:boundedString(item.slug,`revisions.${index}.slug`,256),type:key(item.type,`revisions.${index}.type`),termIds:Object.freeze(termIds),...(item.snapshot===undefined?{}:{snapshot:schemaValue(item.snapshot,`revisions.${index}.snapshot`)}),editor:boundedString(item.editor,`revisions.${index}.editor`,512),createdAt:iso(item.createdAt,`revisions.${index}.createdAt`)})}
function duplicates<T>(items:readonly T[],id:(item:T)=>string,field:string):void{const seen=new Set<string>();for(const item of items){const value=id(item);if(seen.has(value))fail('validation','contains duplicate identity',field);seen.add(value)}}
function assertTermGraph(terms:readonly TermItem[]):void{const byId=new Map(terms.map((item)=>[item.id,item]));for(const item of terms){if(item.parentId===null){if(item.depth!==0)fail('validation','root term depth must be zero',`term:${item.id}`);continue}const parent=byId.get(item.parentId);if(!parent)throw new ContentImportError('validation','term references missing parent',`term:${item.id}`);if(parent.taxonomy!==item.taxonomy)fail('validation','term parent must share taxonomy',`term:${item.id}`);if(item.depth!==parent.depth+1)fail('validation','term depth does not match parent',`term:${item.id}`);const seen=new Set([item.id]);let cursor:TermItem|undefined=parent;while(cursor){if(seen.has(cursor.id))fail('validation','term hierarchy contains a cycle',`term:${item.id}`);seen.add(cursor.id);cursor=cursor.parentId===null?undefined:byId.get(cursor.parentId)}}}
function assertEntryGraph(entries:readonly EntryItem[]):void{const byId=new Map(entries.map((item)=>[item.id,item]));for(const item of entries){if(item.parentId===null)continue;const parent=byId.get(item.parentId);if(!parent)throw new ContentImportError('validation','entry references missing parent',`entry:${item.id}`);if(parent.type!==item.type)fail('validation','entry parent must share content type',`entry:${item.id}`);const seen=new Set([item.id]);let cursor:EntryItem|undefined=parent;while(cursor){if(seen.has(cursor.id))fail('validation','entry hierarchy contains a cycle',`entry:${item.id}`);seen.add(cursor.id);cursor=cursor.parentId===null?undefined:byId.get(cursor.parentId)}}}
function assertLimits(limits:ContentImportLimits):void{for(const [name,value] of Object.entries(limits)){if(!Number.isSafeInteger(value)||value<1)fail('validation','must be a positive safe integer',`limits.${name}`)}if(limits.batchSize>1000)fail('validation','batchSize must be <= 1000','limits.batchSize')}
/** `exportContent` names the terms on each entry. In here an entry has their ids, and the taxonomies are a list of their own. */
function fromArchive({ exportedAt, terms: listed, entries, types = [], statuses = [], revisions = [], settings: _settings, ...rest }: Record<string, unknown>, limits: ContentImportLimits): Record<string, unknown> {
  const terms = new Map<string, unknown>()
  const add = (raw: unknown, field: string) => {
    const term = plain(raw, field), id = uuid(term.id, `${field}.id`)
    if (!terms.has(id)) terms.set(id, { ...term, createdAt: term.createdAt ?? exportedAt })
    return id
  }
  for (const [index, term] of array(listed ?? [], 'terms', Math.max(limits.maxEntries * 10, limits.maxDefinitions)).entries()) add(term, `terms.${index}`)
  const converted = array(entries, 'entries', limits.maxEntries).map((raw, index) => {
    const { terms: own, ...entry } = plain(raw, `entries.${index}`)
    return { ...entry, termIds: array(own ?? [], `entries.${index}.terms`, 10_000).map((term, at) => add(term, `entries.${index}.terms.${at}`)).sort() }
  })
  const taxonomies = new Set(array(types, 'types', limits.maxDefinitions).map(parseType).flatMap(({ definition, versions }) => [definition, ...versions.map((version) => version.definition)]).flatMap((definition) => definition.taxonomies))
  const known = new Map([...terms].filter(([, term]) => taxonomies.has((term as { taxonomy: string }).taxonomy)))
  // A version can name a category that was deleted since.
  const versions = array(revisions, 'revisions', limits.maxRevisions).map((raw, index) => {
    const revision = plain(raw, `revisions.${index}`)
    return { ...revision, termIds: array(revision.termIds, `revisions.${index}.termIds`, 10_000).filter((id) => known.has(String(id))) }
  })
  return {
    ...rest, generatedAt: exportedAt, types, statuses, revisions: versions, entries: converted, taxonomies: [...taxonomies].sort().map((key) => ({ key, version: '1' })),
    terms: [...known.values()],
  }
}
async function parseBundle(input:Uint8Array,limits:ContentImportLimits):Promise<ParsedBundle>{
  assertLimits(limits);if(input.byteLength>limits.maxBytes)fail('limit','input exceeds maxBytes','input')
  let decoded:unknown;try{decoded=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(input))}catch{fail('validation','input is not valid UTF-8 JSON','input')}
  const file=plain(decoded,'bundle');schemaValue(file,'bundle');const root=file.exportedAt===undefined?file:fromArchive(file,limits);for(const name of Object.keys(root))if(!['version','generatedAt','types','statuses','taxonomies','terms','entries','revisions'].includes(name))fail('validation','unsupported bundle property',name)
  if(root.version!==1)fail('validation','unsupported bundle version','version');const generatedAt=iso(root.generatedAt,'generatedAt')
  const types=array(root.types,'types',limits.maxDefinitions).map(parseType),statuses=array(root.statuses,'statuses',limits.maxDefinitions).map(parseStatus),taxonomies=array(root.taxonomies,'taxonomies',limits.maxDefinitions).map(parseTaxonomy)
  if(types.length+statuses.length+taxonomies.length>limits.maxDefinitions)fail('limit','definitions exceed maxDefinitions','definitions')
  const terms=array(root.terms,'terms',Math.max(limits.maxEntries*10,limits.maxDefinitions)).map(parseTerm),entries=array(root.entries,'entries',limits.maxEntries).map(parseEntry),revisions=array(root.revisions,'revisions',limits.maxRevisions).map(parseRevision)
  for(const item of types){if(await canonicalContentMigrationHash(item.definition)!==item.canonicalHash)fail('validation','type canonicalHash does not match normalized definition',`type:${item.key}`);for(const version of item.versions)if(await canonicalContentMigrationHash(version.definition)!==version.canonicalHash)fail('validation','type version hash does not match normalized definition',`type:${item.key}@${version.revision}`);const current=item.versions.find((version)=>version.revision===item.revision);if(!current||current.canonicalHash!==item.canonicalHash)fail('validation','current type revision is absent or mismatched',`type:${item.key}`)}
  for(const item of statuses){if(await canonicalContentMigrationHash(item.definition)!==item.canonicalHash)fail('validation','status canonicalHash does not match normalized definition',`status:${item.key}`);for(const version of item.versions)if(await canonicalContentMigrationHash(version.definition)!==version.canonicalHash)fail('validation','status version hash does not match normalized definition',`status:${item.key}@${version.revision}`);const current=item.versions.find((version)=>version.revision===item.revision);if(!current||current.canonicalHash!==item.canonicalHash)fail('validation','current status revision is absent or mismatched',`status:${item.key}`)}
  duplicates(types,(item)=>item.key,'types');duplicates(statuses,(item)=>item.key,'statuses');duplicates(taxonomies,(item)=>item.key,'taxonomies');duplicates(terms,(item)=>item.id,'terms');duplicates(entries,(item)=>item.id,'entries');duplicates(revisions,(item)=>item.id,'revisions');assertTermGraph(terms);assertEntryGraph(entries)
  const taxonomyKeys=new Set(taxonomies.map((item)=>item.key)),termIds=new Set(terms.map((item)=>item.id)),termById=new Map(terms.map((item)=>[item.id,item])),entryIds=new Set(entries.map((item)=>item.id)),typeKeys=new Set(types.map((item)=>item.key)),statusKeys=new Set(statuses.map((item)=>item.key))
  for(const type of types){for(const definition of [type.definition,...type.versions.map((version)=>version.definition)]){for(const statusKey of definition.statusKeys??[])if(!statusKeys.has(statusKey))fail('validation','type definition references missing status',`type:${type.key}`);for(const taxonomy of definition.taxonomies)if(!taxonomyKeys.has(taxonomy))fail('validation','type definition references missing taxonomy',`type:${type.key}`)}}
  for(const term of terms){if(!taxonomyKeys.has(term.taxonomy))fail('validation','term references missing taxonomy',`term:${term.id}`);if(term.parentId!==null&&!termIds.has(term.parentId))fail('validation','term references missing parent',`term:${term.id}`)}
  for(const entry of entries){const type=types.find((item)=>item.key===entry.type),status=statuses.find((item)=>item.key===entry.status);if(!type||!typeKeys.has(entry.type))throw new ContentImportError('validation','entry references missing type',`entry:${entry.id}`);if(!status||!statusKeys.has(entry.status))throw new ContentImportError('validation','entry references missing status',`entry:${entry.id}`);const typeVersion=type.versions.find((version)=>version.revision===entry.typeDefinitionRevision),statusVersion=status.versions.find((version)=>version.revision===entry.statusDefinitionRevision);if(!typeVersion)throw new ContentImportError('validation','entry type revision is absent from bundle',`entry:${entry.id}`);if(!statusVersion)throw new ContentImportError('validation','entry status revision is absent from bundle',`entry:${entry.id}`);if(typeVersion.definition.statusKeys!==undefined&&!typeVersion.definition.statusKeys.includes(entry.status))fail('validation','entry status is not allowed by bundled type',`entry:${entry.id}`);if(entry.featuredMedia!==null&&!typeVersion.definition.supports.includes('featuredImage'))fail('validation','featured image is not supported by bundled type',`entry:${entry.id}`);if(entry.parentId!==null&&!entryIds.has(entry.parentId))fail('validation','entry references missing parent',`entry:${entry.id}`);for(const id of entry.termIds){const term=termById.get(id);if(!term)fail('validation','entry references missing term',`entry:${entry.id}`);if(!typeVersion.definition.taxonomies.includes(term!.taxonomy))fail('validation','entry term taxonomy is not allowed by pinned type definition',`entry:${entry.id}`)}}
  for(const revision of revisions){const entry=entries.find((item)=>item.id===revision.entryId);if(!entry||!entryIds.has(revision.entryId))throw new ContentImportError('validation','revision references missing entry',`revision:${revision.id}`);if(revision.type!==entry.type)fail('validation','revision type does not match entry',`revision:${revision.id}`);for(const id of revision.termIds)if(!termIds.has(id))fail('validation','revision references missing term',`revision:${revision.id}`)}
  const bundle:ContentExportBundle=Object.freeze({version:1,generatedAt,types:Object.freeze(types.map((item)=>schemaValue(item))),statuses:Object.freeze(statuses.map((item)=>schemaValue(item))),taxonomies:Object.freeze(taxonomies.map((item)=>schemaValue(item))),terms:Object.freeze(terms.map((item)=>schemaValue(item))),entries:Object.freeze(entries.map((item)=>schemaValue(item))),revisions:Object.freeze(revisions.map((item)=>schemaValue(item)))})
  return Object.freeze({bundle,types:Object.freeze(types),statuses:Object.freeze(statuses),taxonomies:Object.freeze(taxonomies),terms:Object.freeze(terms),entries:Object.freeze(entries),revisions:Object.freeze(revisions),manifestHash:await canonicalContentMigrationHash(bundle)})
}
export async function parseContentImport(input:Uint8Array,limits:ContentImportLimits):Promise<ContentExportBundle>{return (await parseBundle(input,limits)).bundle}

interface StoredJournalPayload {session:ContentImportSession;batches:readonly {batch:number;beforeImage:ContentSchemaValue}[]}
interface JournalRow extends Record<string,unknown>{importId:string;hostSessionId:string;manifestHash:string;planHash:string;state:ContentImportSession['state'];version:number|string;nextSection:string|null;nextOffset:number|string|null;highWaterMark:string|null;payload:unknown}
interface Receipt {kind:'start'|ContentImportCommandKind;commandHash:string;principalScope:string;session:ContentImportSession}
function sessionFromRow(row:JournalRow):ContentImportSession{const payload=rowJson(row.payload),stored=plain(payload.session,'journal.session') as unknown as ContentImportSession,staging=plain(stored.staging,'journal.session.staging') as unknown as ContentImportStaging;return Object.freeze({...stored,id:String(row.importId),planHash:String(row.planHash),manifestHash:String(row.manifestHash),state:row.state,journalVersion:String(row.version),nextSection:row.nextSection as ContentImportSection|null,nextOffset:Number(row.nextOffset??0),...(row.highWaterMark===null?{}:{publishedCorpusVersion:String(row.highWaterMark)}),staging:Object.freeze({...staging,hostSessionId:String(row.hostSessionId)})})}
const journalColumns = sql`journal.import_id AS "importId", journal.host_session_id AS "hostSessionId",
  journal.manifest_hash AS "manifestHash", journal.plan_hash AS "planHash", journal.state, journal.version,
  journal.next_section AS "nextSection", journal.next_offset AS "nextOffset",
  journal.high_water_mark AS "highWaterMark", journal.payload`
async function readJournalRow(tx: ContentImportReadDb, sessionId: string): Promise<JournalRow | undefined> {
  const [row] = await execRows<JournalRow>(tx, sql`SELECT ${journalColumns}
    FROM content_import_journal AS journal WHERE journal.import_id = ${sessionId}`)
  return row
}
interface ReceiptEvidence {readonly receipt:Receipt;readonly payloadBytes:string}
function parseReceiptEvidence(payload: unknown): ReceiptEvidence {
  const value = rowJson(payload)
  if (typeof value.kind !== 'string' || typeof value.commandHash !== 'string'
    || typeof value.principalScope !== 'string' || typeof value.session !== 'object') {
    fail('integrity', 'committed import receipt payload is malformed')
  }
  return Object.freeze({
    receipt: value as unknown as Receipt,
    payloadBytes: typeof payload === 'string' ? payload : JSON.stringify(payload),
  })
}
async function readReceiptEvidence(tx: ContentImportReadDb, operationId: string): Promise<ReceiptEvidence | undefined> {
  const [row] = await execRows<{ payload: unknown }>(tx, sql`SELECT payload
    FROM content_lifecycle_journal
    WHERE operation_id = ${operationId} AND kind LIKE 'content:import:%' AND state = 'committed' LIMIT 1`)
  return row ? parseReceiptEvidence(row.payload) : undefined
}
async function readPublishEvidence(db: ContentImportD1PreparationDb, sessionId: string, operationId: string) {
  const [row] = await execRows<JournalRow & { receiptOperationId: string | null; receiptPayload: unknown }>(db, sql`SELECT ${journalColumns},
    receipt.operation_id AS "receiptOperationId", receipt.payload AS "receiptPayload"
    FROM (SELECT 1) AS requested
    LEFT JOIN content_import_journal AS journal ON journal.import_id = ${sessionId}
    LEFT JOIN content_lifecycle_journal AS receipt ON receipt.operation_id = ${operationId}
      AND receipt.kind LIKE 'content:import:%' AND receipt.state = 'committed'`)
  return {
    journal: row?.importId == null ? undefined : row,
    receiptEvidence: row?.receiptOperationId == null ? undefined : parseReceiptEvidence(row.receiptPayload),
  }
}
async function readReceipt(tx:ContentImportReadDb,operationId:string):Promise<Receipt|undefined>{return (await readReceiptEvidence(tx,operationId))?.receipt}
function prepareExactReplayGuard(db:ContentImportD1PreparationDb,operationId:string,kind:'start'|ContentImportCommandKind,evidence:ReceiptEvidence,row:JournalRow,session:ContentImportSession):D1BatchItem{const journalPayloadBytes=typeof row.payload==='string'?row.payload:JSON.stringify(row.payload),section=session.nextSection===null?sql`journal.next_section IS NULL`:sql`journal.next_section=${session.nextSection}`;return db.prepare(sql`SELECT CASE WHEN EXISTS (SELECT 1 FROM content_lifecycle_journal AS receipt JOIN content_import_journal AS journal ON journal.import_id=${session.id} WHERE receipt.operation_id=${operationId} AND receipt.kind=${`content:import:${kind}`} AND receipt.state='committed' AND receipt.payload=${evidence.payloadBytes} AND journal.payload=${journalPayloadBytes} AND journal.host_session_id=${session.staging.hostSessionId} AND journal.plan_hash=${session.planHash} AND journal.manifest_hash=${session.manifestHash} AND journal.state=${session.state} AND journal.version=${Number(session.journalVersion)} AND ${section} AND journal.next_offset=${session.nextOffset} AND journal.high_water_mark IS ${session.publishedCorpusVersion??null}) THEN 1 ELSE json_extract('not-json','$') END AS ok`)}
async function insertPendingReceipt(tx:ContentTransaction,operationId:string,kind:'start'|ContentImportCommandKind,hash:string,scope:string):Promise<void>{const now=new Date().toISOString(),payload=schemaValue({kind,commandHash:hash,principalScope:scope});await tx.execute(sql`INSERT INTO content_lifecycle_journal (id,operation_id,kind,state,payload,created_at,updated_at) VALUES (${crypto.randomUUID()},${operationId},${`content:import:${kind}`},'pending',${JSON.stringify(payload)},${now},${now})`)}
async function commitReceipt(tx:ContentTransaction,operationId:string,kind:'start'|ContentImportCommandKind,hash:string,scope:string,session:ContentImportSession):Promise<void>{const payload=schemaValue({kind,commandHash:hash,principalScope:scope,session}),rows=await execRows<{id:string}>(tx,sql`UPDATE content_lifecycle_journal SET state='committed',payload=${JSON.stringify(payload)},updated_at=${new Date().toISOString()} WHERE operation_id=${operationId} AND state='pending' RETURNING id`);if(rows.length!==1)fail('integrity','import command claim disappeared')}

export function createDbContentImportJournal():ContentImportJournal{const journal:ContentImportJournal={
  async claimStart(tx,actor,authorizationInput,authorization,operationId,canonicalStartHash){
    assertActiveContentTransaction(tx);boundedString(operationId,'operationId',256);const auth=await authorization.assert(tx,actor,'start',authorizationInput);if(authorizationInput.expectedPolicyVersion!==undefined&&auth.policyVersion!==authorizationInput.expectedPolicyVersion)fail('authorization','import scope is unavailable')
    const receipt=await readReceipt(tx,operationId);if(receipt){if(receipt.kind!=='start'||receipt.commandHash!==canonicalStartHash||receipt.principalScope!==principalScope(actor))return {kind:'conflict'};return {kind:'replay',session:receipt.session}}
    try{await insertPendingReceipt(tx,operationId,'start',canonicalStartHash,principalScope(actor));return {kind:'new'}}catch(error){if(isUniqueViolation(error))return {kind:'conflict'};throw error}
  },
  async create(plan,staging,actor,operationId,tx){
    assertActiveContentTransaction(tx);if(staging.visibility!=='hiddenUntilPublish')fail('validation','unsupported staging visibility','staging.visibility');const id=uuid(staging.hostSessionId,'staging.hostSessionId'),session:ContentImportSession=Object.freeze({id,planHash:plan.planHash,manifestHash:plan.manifestHash,state:'validated',staging:Object.freeze(staging),scope:plan.scope,conflictPolicy:plan.conflictPolicy,requiredAuthority:plan.requiredAuthority,authorizationPolicyVersion:plan.authorizationPolicyVersion,destinationCorpusVersion:plan.destinationCorpusVersion,mappings:plan.mappings,appliedBatches:0,journalVersion:'0',nextSection:'type',nextOffset:0}),payload:StoredJournalPayload={session,batches:Object.freeze([])},now=new Date().toISOString()
    try{await tx.execute(sql`INSERT INTO content_import_journal (import_id,host_session_id,manifest_hash,plan_hash,state,version,next_section,next_offset,payload,created_at,updated_at) VALUES (${id},${staging.hostSessionId},${plan.manifestHash},${plan.planHash},'validated',0,'type',0,${JSON.stringify(schemaValue(payload))},${now},${now})`)}catch(error){if(isUniqueViolation(error))fail('conflict','staging session already exists');throw error}
    const pending=(await execRows<{payload:unknown}>(tx,sql`SELECT payload FROM content_lifecycle_journal WHERE operation_id=${operationId} AND state='pending'`))[0];if(!pending)fail('integrity','start claim disappeared');const raw=rowJson(pending!.payload),hash=boundedString(raw.commandHash,'receipt.commandHash',128),scope=boundedString(raw.principalScope,'receipt.principalScope',1024);await commitReceipt(tx,operationId,'start',hash,scope,session);return session
  },
  async claimCommand(tx,sessionId,actor,kind,command,canonicalCommandHash,authorization){
    assertActiveContentTransaction(tx);boundedString(sessionId,'sessionId',128);boundedString(command.operationId,'operationId',256)
    const authInput:ContentImportAuthorizationInput={scope:stableScope(command.scope),requiredAuthority:stableAuthority(command.requiredAuthority),expectedPolicyVersion:command.expectedAuthorizationPolicyVersion};const auth=await authorization.assert(tx,actor,kind,authInput);if(auth.policyVersion!==command.expectedAuthorizationPolicyVersion)fail('authorization','import scope is unavailable')
    const receipt=await readReceipt(tx,command.operationId);if(receipt){if(receipt.kind!==kind||receipt.commandHash!==canonicalCommandHash||receipt.principalScope!==principalScope(actor))return {kind:'conflict'};return {kind:'replay',session:receipt.session}}
    const expectedVersion=Number(command.expectedJournalVersion);if(!Number.isSafeInteger(expectedVersion)||expectedVersion<0)fail('validation','expectedJournalVersion is invalid','expectedJournalVersion');const sectionPredicate=command.expectedSection===null?sql`next_section IS NULL`:sql`next_section=${command.expectedSection}`
    const rows=await execRows<JournalRow>(tx,sql`UPDATE content_import_journal SET version=version+1,updated_at=${new Date().toISOString()} WHERE import_id=${sessionId} AND plan_hash=${command.expectedPlanHash} AND manifest_hash=${command.expectedManifestHash} AND version=${expectedVersion} AND ${sectionPredicate} AND next_offset=${command.expectedOffset} RETURNING import_id AS "importId",host_session_id AS "hostSessionId",manifest_hash AS "manifestHash",plan_hash AS "planHash",state,version,next_section AS "nextSection",next_offset AS "nextOffset",high_water_mark AS "highWaterMark",payload`)
    const row=rows[0];if(!row){if(!await readJournalRow(tx,sessionId))fail('authorization','import session is unavailable');fail('stale-journal','journal coordinate changed')}
    const session=sessionFromRow(row!);if(!sameScope(session.scope,authInput.scope)||!sameAuthority(session.requiredAuthority,authInput.requiredAuthority)||session.authorizationPolicyVersion!==command.expectedAuthorizationPolicyVersion)fail('authorization','import session is unavailable')
    try{await insertPendingReceipt(tx,command.operationId,kind,canonicalCommandHash,principalScope(actor))}catch(error){if(isUniqueViolation(error))return {kind:'conflict'};throw error}return {kind:'new',session}
  },
  async get(tx,sessionId,_actor){assertActiveContentTransaction(tx);const row=await readJournalRow(tx,sessionId);if(!row)fail('authorization','import session is unavailable');return sessionFromRow(row!)},
  async recordBatch(sessionId,batch,beforeImage,tx){
    assertActiveContentTransaction(tx);if(!Number.isSafeInteger(batch)||batch<0)fail('validation','batch must be non-negative','batch');const row=await readJournalRow(tx,sessionId);if(!row)fail('authorization','import session is unavailable');const payload=rowJson(row!.payload),batches=Array.isArray(payload.batches)?payload.batches as {batch:number;beforeImage:ContentSchemaValue}[]:[];if(batches.some((item)=>item.batch===batch))fail('integrity','duplicate import batch');const next=schemaValue({...payload,batches:[...batches,{batch,beforeImage}]});await tx.execute(sql`UPDATE content_import_journal SET payload=${JSON.stringify(next)},updated_at=${new Date().toISOString()} WHERE import_id=${sessionId}`)
  },
  async readBatchesReverse(tx,sessionId,expectedPlanHash,expectedManifestHash){
    assertActiveContentTransaction(tx);const row=await readJournalRow(tx,sessionId);if(!row||row.planHash!==expectedPlanHash||row.manifestHash!==expectedManifestHash)fail('authorization','import session is unavailable');const payload=rowJson(row!.payload),batches=Array.isArray(payload.batches)?payload.batches as {batch:number;beforeImage:ContentSchemaValue}[]:[];const sorted=[...batches].sort((a,b)=>b.batch-a.batch);for(let i=0;i<sorted.length;i++)if(sorted[i]!.batch!==sorted.length-1-i)fail('integrity','import batch ledger is not contiguous');return Object.freeze(sorted.map((item)=>Object.freeze(item)))
  },
  async transition(sessionId,from,to,tx){assertActiveContentTransaction(tx);const rows=await execRows<{importId:string}>(tx,sql`UPDATE content_import_journal SET state=${to},updated_at=${new Date().toISOString()} WHERE import_id=${sessionId} AND state=${from} RETURNING import_id AS "importId"`);if(rows.length!==1)fail('stale-journal','import state changed')},
  async completeCommand(tx,sessionId,kind,command,canonicalCommandHash,result){
    assertActiveContentTransaction(tx);const row=await readJournalRow(tx,sessionId);if(!row)fail('authorization','import session is unavailable');const payload=rowJson(row!.payload),next=schemaValue({...payload,session:result}),highWaterMark=result.publishedCorpusVersion??row!.highWaterMark,updated=await execRows<{importId:string}>(tx,sql`UPDATE content_import_journal SET state=${result.state},next_section=${result.nextSection},next_offset=${result.nextOffset},high_water_mark=${highWaterMark},payload=${JSON.stringify(next)},updated_at=${new Date().toISOString()} WHERE import_id=${sessionId} AND version=${Number(result.journalVersion)} RETURNING import_id AS "importId"`);if(updated.length!==1)fail('stale-journal','journal claim was lost')
    const pending=(await execRows<{payload:unknown}>(tx,sql`SELECT payload FROM content_lifecycle_journal WHERE operation_id=${command.operationId} AND state='pending'`))[0];if(!pending)fail('integrity','command claim disappeared');const receipt=rowJson(pending!.payload);if(receipt.commandHash!==canonicalCommandHash)fail('integrity','command claim hash changed');await commitReceipt(tx,command.operationId,kind,canonicalCommandHash,boundedString(receipt.principalScope,'receipt.principalScope',1024),result)
  },
};return Object.freeze(journal)}

function bundleLimits(bundle:ContentExportBundle):ContentImportLimits{const bytes=new TextEncoder().encode(JSON.stringify(bundle)).byteLength;return Object.freeze({maxBytes:Math.max(bytes,1),maxDefinitions:Math.max(bundle.types.length+bundle.statuses.length+bundle.taxonomies.length,1),maxEntries:Math.max(bundle.entries.length,bundle.terms.length,1),maxRevisions:Math.max(bundle.revisions.length,1),batchSize:100})}
function mappingFor(parsed:ParsedBundle):Record<ContentImportMappingKey,string>{const out={} as Record<ContentImportMappingKey,string>;for(const item of parsed.types)out[`type:${item.key}`]=item.key;for(const item of parsed.statuses)out[`status:${item.key}`]=item.key;for(const item of parsed.taxonomies)out[`taxonomy:${item.key}`]=item.key;for(const item of parsed.terms)out[`term:${item.id}`]=item.id;for(const item of parsed.entries)out[`entry:${item.id}`]=item.id;for(const item of parsed.revisions)out[`revision:${item.id}`]=item.id;return out}
/** A definition can go back to what it was before. Entries belong to the last version of it. */
function latestVersion(versions:readonly DefinitionVersionRow[],canonicalHash:string):DefinitionVersionRow|undefined{return versions.filter((row)=>row.canonicalHash===canonicalHash).pop()}
function definitionRevisionMappingKey(kind:'type'|'status',keyValue:string,sourceRevision:number):ContentImportMappingKey{return `${kind}:${keyValue}@${sourceRevision}` as ContentImportMappingKey}
function mappedDefinitionRevision(mappings:ContentImportMappings,kind:'type'|'status',keyValue:string,sourceRevision:number):number{const raw=mappings[definitionRevisionMappingKey(kind,keyValue,sourceRevision)],revision=Number(raw);if(!Number.isSafeInteger(revision)||revision<1)fail('stale-plan',`missing ${kind} definition revision mapping for ${keyValue}@${sourceRevision}`);return revision}
function conservativeAuthority(scope:ContentImportScope):readonly ContentImportRequiredAuthority[]{return Object.freeze(scope.typeKeys.map((typeKey)=>Object.freeze({typeKey,branches:ALL_BRANCHES})))}
function conflict(code:string,message:string,fieldPath?:string):ContentOperationError{return Object.freeze({code,category:'conflict',message,...(fieldPath?{fieldPath}:{})})}
function addBranch(branches:Map<string,Set<ContentImportCapabilityBranch>>,typeKey:string,...items:ContentImportCapabilityBranch[]):void{const set=branches.get(typeKey);if(!set)fail('authorization','import scope is unavailable');for(const item of items)set!.add(item)}
async function assertImportAuthorized(tx:ContentImportReadDb,actor:Actor,authorization:ContentImportAuthorization,action:'plan'|'start'|ContentImportCommandKind,input:ContentImportAuthorizationInput):Promise<string>{try{const result=await authorization.assert(tx,actor,action,input);if(!result||typeof result.policyVersion!=='string'||!result.policyVersion)fail('authorization','import scope is unavailable');return result.policyVersion}catch(error){if(error instanceof ContentImportError)throw error;return fail('authorization','import scope is unavailable')}}
interface DefinitionCurrentRow extends Record<string,unknown>{key:string;origin:'code'|'db'|'import';version:number|string;active:boolean;currentRevision:number|string;canonicalHash:string;definition:unknown}
interface DefinitionVersionRow extends Record<string,unknown>{kind:'type'|'status';key:string;revision:number|string;canonicalHash:string}
interface TermConflictRow extends Record<string,unknown>{id:string;taxonomy:string;slug:string;name:string;parentId:string|null;depth:number|string}
interface EntryConflictRow extends Record<string,unknown>{id:string;type:string;slug:string;author:string;status:string;visibility:'public'|'private'|'members'}
interface RevisionConflictRow extends Record<string,unknown>{id:string;entryId:string}
function sqlList(values:readonly string[]):SQLWrapper{return sql.join(values.map((value)=>sql`${value}`),sql`, `)}
interface ContentDestinationCorpusReader { execute(query:SQLWrapper):Promise<unknown> }
interface ContentDestinationCorpusSnapshot { readonly scope:ContentImportScope; readonly mappedTypeKeys:readonly string[]; readonly statusKeys:readonly string[]; readonly taxonomyKeys:readonly string[]; readonly types:readonly ContentSchemaValue[]; readonly statuses:readonly ContentSchemaValue[]; readonly versions:readonly ContentSchemaValue[]; readonly entries:readonly ContentSchemaValue[]; readonly assignments:readonly ContentSchemaValue[]; readonly terms:readonly ContentSchemaValue[]; readonly revisions:readonly ContentSchemaValue[] }
function corpusJson(value:unknown,field:string):ContentSchemaValue{if(typeof value!=='string')return schemaValue(value,field);try{return schemaValue(JSON.parse(value) as unknown,field)}catch{return fail('integrity',`${field} contains invalid JSON`)}}
function corpusDate(value:unknown,field:string):string{if(!(value instanceof Date)&&typeof value!=='string')return fail('integrity',`${field} contains an invalid timestamp`);const date=value instanceof Date?value:new Date(value);if(Number.isNaN(date.getTime()))return fail('integrity',`${field} contains an invalid timestamp`);return date.toISOString()}
function corpusNullableDate(value:unknown,field:string):string|null{return value===null||value===undefined?null:corpusDate(value,field)}
function corpusNullableString(value:unknown):string|null{return value===null||value===undefined?null:String(value)}
function corpusInteger(value:unknown,field:string):number{const number=Number(value);if(!Number.isSafeInteger(number))return fail('integrity',`${field} contains an invalid integer`);return number}
function canonicalDefinitionRow(row:Record<string,unknown>):ContentSchemaValue{return schemaValue({key:String(row.key),origin:String(row.origin),version:corpusInteger(row.version,'definition.version'),active:boolValue(row.active),currentRevision:corpusInteger(row.currentRevision,'definition.currentRevision'),canonicalHash:String(row.canonicalHash),definition:corpusJson(row.definition,'definition.definition'),shadowedDbVersion:row.shadowedDbVersion===null||row.shadowedDbVersion===undefined?null:corpusInteger(row.shadowedDbVersion,'definition.shadowedDbVersion')})}
function canonicalDefinitionVersionRow(row:Record<string,unknown>):ContentSchemaValue{return schemaValue({kind:String(row.kind),key:String(row.key),revision:corpusInteger(row.revision,'definitionVersion.revision'),canonicalHash:String(row.canonicalHash),definition:corpusJson(row.definition,'definitionVersion.definition'),origin:String(row.origin),createdAt:corpusDate(row.createdAt,'definitionVersion.createdAt')})}
function canonicalEntryRow(row:Record<string,unknown>):ContentSchemaValue{return schemaValue({id:String(row.id),slug:String(row.slug),type:String(row.type),title:String(row.title),body:String(row.body),status:String(row.status),visibility:String(row.visibility),publishedAt:corpusNullableDate(row.publishedAt,'entry.publishedAt'),author:String(row.author),createdAt:corpusDate(row.createdAt,'entry.createdAt'),updatedAt:corpusDate(row.updatedAt,'entry.updatedAt'),parentId:corpusNullableString(row.parentId),menuOrder:corpusInteger(row.menuOrder,'entry.menuOrder'),templateKey:corpusNullableString(row.templateKey),excerpt:String(row.excerpt),featuredMedia:row.featuredMedia===null||row.featuredMedia===undefined?null:corpusJson(row.featuredMedia,'entry.featuredMedia'),commentStatus:String(row.commentStatus),pingStatus:String(row.pingStatus),sticky:boolValue(row.sticky),format:corpusNullableString(row.format),deletedAt:corpusNullableDate(row.deletedAt,'entry.deletedAt'),lastEditedBy:String(row.lastEditedBy),typeDefinitionRevision:corpusInteger(row.typeDefinitionRevision,'entry.typeDefinitionRevision'),statusDefinitionRevision:corpusInteger(row.statusDefinitionRevision,'entry.statusDefinitionRevision'),hostSessionId:corpusNullableString(row.hostSessionId)})}
function canonicalAssignmentRow(row:Record<string,unknown>):ContentSchemaValue{return schemaValue({entryId:String(row.entryId),termId:String(row.termId)})}
function canonicalTermRow(row:Record<string,unknown>):ContentSchemaValue{return schemaValue({id:String(row.id),taxonomy:String(row.taxonomy),slug:String(row.slug),name:String(row.name),parentId:corpusNullableString(row.parentId),depth:corpusInteger(row.depth,'term.depth'),createdAt:corpusDate(row.createdAt,'term.createdAt'),hostSessionId:corpusNullableString(row.hostSessionId)})}
function canonicalRevisionRow(row:Record<string,unknown>):ContentSchemaValue{return schemaValue({id:String(row.id),entryId:String(row.entryId),title:String(row.title),body:String(row.body),slug:String(row.slug),type:String(row.type),termIds:corpusJson(row.termIds,'revision.termIds'),snapshot:row.snapshot===null||row.snapshot===undefined?null:corpusJson(row.snapshot,'revision.snapshot'),editor:String(row.editor),createdAt:corpusDate(row.createdAt,'revision.createdAt'),hostSessionId:corpusNullableString(row.hostSessionId)})}
const importCurrentDefinitionColumns = sql`key, origin, version, active, current_revision AS "currentRevision",
  canonical_hash AS "canonicalHash", definition, shadowed_db_version AS "shadowedDbVersion",
  host_session_id AS "hostSessionId", created_at AS "createdAt", updated_at AS "updatedAt"`
const importDefinitionVersionColumns = sql`definition_kind AS kind, definition_key AS key, revision,
  canonical_hash AS "canonicalHash", definition, origin, host_session_id AS "hostSessionId", created_at AS "createdAt"`

async function readDestinationCorpusEvidence(tx:ContentDestinationCorpusReader,scope:ContentImportScope,extraTaxonomyKeys:readonly string[]=[]){
  const mappedTypeKeys=scope.typeKeys
  const typeRows=[...(await execRowsForList<Record<string,unknown>>(tx,mappedTypeKeys,(list)=>sql`SELECT ${importCurrentDefinitionColumns} FROM content_type_definitions WHERE key IN (${list}) ORDER BY key`))].sort((a,b)=>String(a.key).localeCompare(String(b.key)))
  const types=Object.freeze(typeRows.map(canonicalDefinitionRow))
  const statusRows=await execRows<Record<string,unknown>>(tx,sql`SELECT ${importCurrentDefinitionColumns} FROM content_status_definitions ORDER BY key`)
  const statuses=Object.freeze(statusRows.map(canonicalDefinitionRow))
  const statusKeys=statusRows.map((row)=>String(row.key))
  const ownTaxonomyKeys=[...new Set(typeRows.flatMap((row)=>{try{return normalizeContentTypeDefinition((typeof row.definition==='string'?JSON.parse(row.definition):row.definition) as ContentTypeDefinition).taxonomies}catch{return []}}))].sort()
  const taxonomyKeys=[...new Set([...extraTaxonomyKeys,...ownTaxonomyKeys])].sort()
  const definitionKeys=[...mappedTypeKeys.map((key)=>`type:${key}`),...statusKeys.map((key)=>`status:${key}`)]
  const versionRows=definitionKeys.length?[...(await execRowsForList<Record<string,unknown>>(tx,definitionKeys,(list)=>sql`SELECT ${importDefinitionVersionColumns} FROM content_definition_versions WHERE (definition_kind||':'||definition_key) IN (${list}) ORDER BY definition_kind,definition_key,revision`))].sort((a,b)=>`${a.kind}:${a.key}:${String(a.revision).padStart(20,'0')}`.localeCompare(`${b.kind}:${b.key}:${String(b.revision).padStart(20,'0')}`)):[]
  const versions=Object.freeze(versionRows.map(canonicalDefinitionVersionRow))
  const entryRows=[...(await execRowsForList<Record<string,unknown>>(tx,mappedTypeKeys,(list)=>sql`SELECT id,slug,type,title,body,status,visibility,published_at AS "publishedAt",author,created_at AS "createdAt",updated_at AS "updatedAt",parent_id AS "parentId",menu_order AS "menuOrder",template_key AS "templateKey",excerpt,featured_media AS "featuredMedia",comment_status AS "commentStatus",ping_status AS "pingStatus",sticky,format,deleted_at AS "deletedAt",last_edited_by AS "lastEditedBy",type_definition_revision AS "typeDefinitionRevision",status_definition_revision AS "statusDefinitionRevision",host_session_id AS "hostSessionId" FROM content_entries WHERE type IN (${list}) ORDER BY id`))].sort((a,b)=>String(a.id).localeCompare(String(b.id)))
  const entries=Object.freeze(entryRows.map(canonicalEntryRow))
  const entryIds=entryRows.map((row)=>String(row.id))
  const assignmentRows=entryIds.length?[...(await execRowsForList<Record<string,unknown>>(tx,entryIds,(list)=>sql`SELECT entry_id AS "entryId",term_id AS "termId" FROM content_entry_terms WHERE entry_id IN (${list}) ORDER BY entry_id,term_id`))].sort((a,b)=>`${a.entryId}:${a.termId}`.localeCompare(`${b.entryId}:${b.termId}`)):[]
  const assignments=Object.freeze(assignmentRows.map(canonicalAssignmentRow))
  const termRows=taxonomyKeys.length?[...(await execRowsForList<Record<string,unknown>>(tx,taxonomyKeys,(list)=>sql`SELECT id,taxonomy,slug,name,parent_id AS "parentId",depth,created_at AS "createdAt",host_session_id AS "hostSessionId" FROM content_terms WHERE taxonomy IN (${list}) ORDER BY taxonomy,depth,id`))].sort((a,b)=>String(a.taxonomy).localeCompare(String(b.taxonomy))||Number(a.depth)-Number(b.depth)||String(a.id).localeCompare(String(b.id))):[]
  const terms=Object.freeze(termRows.map(canonicalTermRow))
  const revisionRows=entryIds.length?[...(await execRowsForList<Record<string,unknown>>(tx,entryIds,(list)=>sql`SELECT id,entry_id AS "entryId",title,body,slug,type,term_ids AS "termIds",snapshot,editor,created_at AS "createdAt",host_session_id AS "hostSessionId" FROM content_revisions WHERE entry_id IN (${list}) ORDER BY entry_id,id`))].sort((a,b)=>String(a.entryId).localeCompare(String(b.entryId))||String(a.id).localeCompare(String(b.id))):[]
  const revisions=Object.freeze(revisionRows.map(canonicalRevisionRow))
  const snapshot: ContentDestinationCorpusSnapshot = Object.freeze({scope,mappedTypeKeys:Object.freeze([...mappedTypeKeys]),statusKeys:Object.freeze(statusKeys),taxonomyKeys:Object.freeze(taxonomyKeys),types,statuses,versions,entries,assignments,terms,revisions})
  // The version of the destination covers the taxonomies of its own types, not the extra ones that an import brings.
  const own: ContentDestinationCorpusSnapshot = Object.freeze({...snapshot,taxonomyKeys:Object.freeze(ownTaxonomyKeys),terms:projectTermsToTaxonomies(terms,ownTaxonomyKeys)})
  return { snapshot, own, typeRows, statusRows, versionRows, entryRows, termRows }
}

async function readDestinationCorpus(tx:ContentDestinationCorpusReader,scope:ContentImportScope,extraTaxonomyKeys:readonly string[]=[]):Promise<ContentDestinationCorpusSnapshot>{
  return (await readDestinationCorpusEvidence(tx, scope, extraTaxonomyKeys)).snapshot
}
async function hashDestinationCorpus(snapshot:ContentDestinationCorpusSnapshot):Promise<string>{return canonicalContentMigrationHash(snapshot)}
async function destinationCorpusVersion(tx:ContentDestinationCorpusReader,scope:ContentImportScope):Promise<string>{return hashDestinationCorpus(await readDestinationCorpus(tx,scope))}

function mappedTypeDefinition(item:TypeItem,mappings:ContentImportMappings):ContentTypeDefinition{const keyValue=mappings[`type:${item.key}`]??item.key,statusKeys=item.definition.statusKeys?.map((key)=>mappings[`status:${key}`]??key),taxonomies=item.definition.taxonomies.map((key)=>mappings[`taxonomy:${key}`]??key);return normalizeContentTypeDefinition({...item.definition,key:keyValue,statusKeys,taxonomies})}
function mappedStatusDefinition(item:StatusItem,mappings:ContentImportMappings):ContentStatusDefinition{return normalizeContentStatusDefinition({...item.definition,key:mappings[`status:${item.key}`]??item.key})}
function authorityForImportedEntry(entry:EntryItem,status:StatusItem,actor:Actor,mode:'create'|'replace'):ContentImportCapabilityBranch[]{const branches:ContentImportCapabilityBranch[]=[];if(mode==='create'){branches.push('create',entry.author===actor.userId?'deleteOwn':'deleteOthers');if(entry.visibility==='private'||entry.passwordProtected)branches.push('deletePrivate');if(status.definition.published)branches.push('deletePublished')}else{branches.push(entry.author===actor.userId?'editOwn':'editOthers');if(entry.visibility==='private'||entry.passwordProtected)branches.push('editPrivate');if(status.definition.published)branches.push('editPublished')}if(status.definition.published)branches.push('publish');if(entry.termIds.length)branches.push('manageTerms');return branches}
function authorityForExistingEntry(entry:EntryConflictRow,statusPublished:boolean,actor:Actor):ContentImportCapabilityBranch[]{const branches:ContentImportCapabilityBranch[]=[entry.author===actor.userId?'editOwn':'editOthers'];if(entry.visibility==='private')branches.push('editPrivate');if(statusPublished)branches.push('editPublished');return branches}
async function deterministicUuid(namespace:string,source:string,manifestHash:string):Promise<string>{const hex=await canonicalContentMigrationHash({namespace,source,manifestHash}),chars=hex.slice(0,32).split('');chars[12]='5';chars[16]=((Number.parseInt(chars[16]!,16)&3)|8).toString(16);const value=chars.join('');return `${value.slice(0,8)}-${value.slice(8,12)}-${value.slice(12,16)}-${value.slice(16,20)}-${value.slice(20)}`}

function planMaterial(plan:Omit<ContentImportPlan,'planHash'>):ContentSchemaValue{return schemaValue(plan)}
async function assertPlanHash(plan:ContentImportPlan):Promise<void>{const {planHash,...rest}=plan;if(await canonicalContentMigrationHash(planMaterial(rest))!==planHash)fail('integrity','import plan hash is invalid')}
/** What an import changes that content outside its scope uses too. */
async function readSharedUse(
  tx: ContentImportReadDb,
  { definitions, statuses }: { definitions: boolean; statuses: readonly string[] },
) {
  const definitionRows = definitions || statuses.length > 0
    ? await execRows<{ key: string; definition: unknown }>(tx, sql`SELECT key,definition FROM content_type_definitions ORDER BY key`)
    : []
  const entries = statuses.length > 0 ? await execRowsForList<{ id: string; type: string; status: string }>(tx, statuses, (list)=>sql`SELECT id,type,status FROM content_entries WHERE status IN (${list})`) : []
  const storedTypes = definitionRows.map((row) => {
    try {
      return normalizeContentTypeDefinition((typeof row.definition === 'string' ? JSON.parse(row.definition) : row.definition) as ContentTypeDefinition)
    } catch {
      return fail('integrity', 'destination type definition is malformed')
    }
  })
  return { storedTypes, entries }
}

export async function planContentImport(tx:ContentImportReadDb,actor:Actor,authorization:ContentImportAuthorization,bundle:ContentExportBundle,input:{scope:ContentImportScope;conflictPolicy:ContentImportConflictPolicy}):Promise<ContentImportPlan>{
  return (await derivePlan(tx,actor,authorization,bundle,input)).plan
}
/** The plan, and what it was made from. Both ways to start an import derive it again, because a plan can come from outside. */
async function derivePlan(tx:ContentImportReadDb,actor:Actor,authorization:ContentImportAuthorization,bundle:ContentExportBundle,input:{scope:ContentImportScope;conflictPolicy:ContentImportConflictPolicy}):Promise<{plan:ContentImportPlan;corpus:ContentDestinationCorpusSnapshot}>{
  const scope='prepare' in tx?assertD1Scope(input.scope):stableScope(input.scope)
  if(input.conflictPolicy!=='reject'&&input.conflictPolicy!=='preserve'&&input.conflictPolicy!=='mappedReplacement')fail('validation','invalid conflict policy','conflictPolicy')
  const conservative=conservativeAuthority(scope)
  const firstPolicy=await assertImportAuthorized(tx,actor,authorization,'plan',{scope,requiredAuthority:conservative})
  const bytes=new TextEncoder().encode(JSON.stringify(bundle))
  const parsed=await parseBundle(bytes,bundleLimits(bundle))
  if(parsed.types.some((item)=>!scope.typeKeys.includes(item.key))||parsed.entries.some((item)=>!scope.typeKeys.includes(item.type)))fail('authorization','import scope is unavailable')
  const mappings=mappingFor(parsed)
  const conflicts:ContentOperationError[]=[]
  const branches=new Map(scope.typeKeys.map((typeKey)=>[typeKey,new Set<ContentImportCapabilityBranch>()]))
  const typeKeys=parsed.types.map((item)=>item.key),statusKeys=parsed.statuses.map((item)=>item.key),taxonomyKeys=parsed.taxonomies.map((item)=>item.key)
  const corpus=await readDestinationCorpusEvidence(tx,scope,taxonomyKeys)
  const currentTypes=(corpus.typeRows as DefinitionCurrentRow[]).filter((row)=>typeKeys.includes(row.key)),currentStatuses=(corpus.statusRows as readonly DefinitionCurrentRow[]).filter((row)=>statusKeys.includes(row.key))
  const currentVersions=corpus.versionRows as DefinitionVersionRow[]
  const currentTypeByKey=new Map(currentTypes.map((row)=>[row.key,row])),currentStatusByKey=new Map(currentStatuses.map((row)=>[row.key,row]))
  for(const item of parsed.types){
    const current=currentTypeByKey.get(item.key),destVersions=currentVersions.filter((row)=>row.kind==='type'&&row.key===item.key),maxRevision=Math.max(0,...destVersions.map((row)=>Number(row.revision)));let allocated=0
    addBranch(branches,item.key,'manageType')
    for(const version of item.versions){const match=latestVersion(destVersions,version.canonicalHash);mappings[definitionRevisionMappingKey('type',item.key,version.revision)]=String(match?Number(match.revision):maxRevision+(++allocated))}
    if(current){
      const differs=current.canonicalHash!==item.canonicalHash||boolValue(current.active)!==item.active
      if(input.conflictPolicy==='reject')conflicts.push(conflict('type-conflict',`type ${item.key} already exists`,`type:${item.key}`))
      else if(input.conflictPolicy==='preserve'&&differs)conflicts.push(conflict('type-definition-mismatch',`type ${item.key} differs from preserved destination`,`type:${item.key}`))
      else if(input.conflictPolicy==='mappedReplacement'&&current.origin==='code'&&differs&&parsed.entries.some((entry)=>entry.type===item.key))conflicts.push(conflict('code-type-owned',`type ${item.key} is code-owned and cannot be replaced for imported entries`,`type:${item.key}`))
      else if(input.conflictPolicy==='mappedReplacement'&&current.origin!=='code'&&differs)addBranch(branches,item.key,'migrateAll')
    }
  }
  for(const item of parsed.statuses){
    for(const typeKey of scope.typeKeys)addBranch(branches,typeKey,'manageType')
    const current=currentStatusByKey.get(item.key),destVersions=currentVersions.filter((row)=>row.kind==='status'&&row.key===item.key),maxRevision=Math.max(0,...destVersions.map((row)=>Number(row.revision)));let allocated=0
    for(const version of item.versions){const match=latestVersion(destVersions,version.canonicalHash);mappings[definitionRevisionMappingKey('status',item.key,version.revision)]=String(match?Number(match.revision):maxRevision+(++allocated))}
    if(current){
      const differs=current.canonicalHash!==item.canonicalHash||boolValue(current.active)!==item.active
      if(input.conflictPolicy==='reject')conflicts.push(conflict('status-conflict',`status ${item.key} already exists`,`status:${item.key}`))
      else if(input.conflictPolicy==='preserve'&&differs)conflicts.push(conflict('status-definition-mismatch',`status ${item.key} differs from preserved destination`,`status:${item.key}`))
      else if(input.conflictPolicy==='mappedReplacement'&&current.origin==='code'&&differs&&parsed.entries.some((entry)=>entry.status===item.key))conflicts.push(conflict('code-status-owned',`status ${item.key} is code-owned and cannot be replaced for imported entries`,`status:${item.key}`))
      else if(input.conflictPolicy==='mappedReplacement'&&current.origin!=='code'&&differs)for(const typeKey of scope.typeKeys)addBranch(branches,typeKey,'migrateAll')
    }
  }
  const replaced=(kind:'type'|'status',items:readonly (TypeItem|StatusItem)[],currentByKey:ReadonlyMap<string,DefinitionCurrentRow>)=>input.conflictPolicy!=='mappedReplacement'?[]:items.filter((item)=>{const current=currentByKey.get(item.key);return current!==undefined&&current.origin!=='code'&&(current.canonicalHash!==item.canonicalHash||(kind==='status'&&boolValue(current.active)!==item.active))})
  const changedStatuses=replaced('status',parsed.statuses,currentStatusByKey),changedTypes=replaced('type',parsed.types,currentTypeByKey)
  const shared=await readSharedUse(tx,{definitions:taxonomyKeys.length>0,statuses:changedStatuses.map((item)=>item.key)})
  const askFor=(typeKey:string,...items:ContentImportCapabilityBranch[])=>{branches.set(typeKey,new Set([...(branches.get(typeKey)??[]),...items]))}
  for(const {key:statusKey} of changedStatuses){
    for(const type of shared.storedTypes)if(!type.statusKeys||type.statusKeys.includes(statusKey))askFor(type.key,'manageType','migrateAll')
    for(const entry of shared.entries)if(entry.status===statusKey)askFor(entry.type,'manageType','migrateAll')
  }

  const existingTerms=(corpus.termRows as TermConflictRow[]).filter((row)=>taxonomyKeys.includes(row.taxonomy))
  const termById=new Map(existingTerms.map((row)=>[row.id,row]))
  // A term keeps its id when it moves to another taxonomy, so the ids are looked up everywhere.
  const newTermIds=parsed.terms.map((item)=>item.id).filter((id)=>!termById.has(id)),movedTerms=newTermIds.length?new Set((await execRowsForList<{id:string}>(tx,newTermIds,(list)=>sql`SELECT id FROM content_terms WHERE id IN (${list})`)).map((row)=>row.id)):new Set<string>()
  const inScope=[...parsed.types.flatMap((item)=>[item.definition,...item.versions.map((version)=>version.definition)]),...shared.storedTypes.filter((type)=>scope.typeKeys.includes(type.key))]
  for(const taxonomy of new Set(parsed.terms.map((item)=>item.taxonomy)))if(!inScope.some((type)=>type.taxonomies.includes(taxonomy)))fail('validation','no content type of this import uses this taxonomy',`taxonomy:${taxonomy}`)
  const termByPath=new Map(existingTerms.map((row)=>[`${row.taxonomy}:${row.parentId??''}:${row.slug}`,row]))
  for(const item of [...parsed.terms].sort((a,b)=>a.depth-b.depth||a.id.localeCompare(b.id))){
    const mappedTax=mappings[`taxonomy:${item.taxonomy}`]??item.taxonomy
    const mappedParent=item.parentId===null?null:(mappings[`term:${item.parentId}`]??item.parentId)
    const byId=termById.get(item.id),byPath=termByPath.get(`${mappedTax}:${mappedParent??''}:${item.slug}`),existing=byId??byPath
    if(movedTerms.has(item.id)||(byId&&byId.taxonomy!==mappedTax)){conflicts.push(conflict('term-conflict',`term ${item.id} belongs to another taxonomy here`,`term:${item.id}`));continue}
    if(byId&&byPath&&byId.id!==byPath.id){conflicts.push(conflict('term-conflict-ambiguous',`term ${item.id} collides by both id and sibling slug`,`term:${item.id}`));continue}
    if(existing){if(input.conflictPolicy==='reject')conflicts.push(conflict('term-conflict',`term ${item.id} conflicts with destination term ${existing.id}`,`term:${item.id}`));else mappings[`term:${item.id}`]=existing.id}
    if(existing&&input.conflictPolicy==='mappedReplacement'&&(existing.name!==item.name||existing.slug!==item.slug||existing.parentId!==mappedParent||Number(existing.depth)!==item.depth)){
      for(const type of shared.storedTypes)if(type.taxonomies.includes(mappedTax))askFor(type.key,'manageTerms')
    }
  }
  if(parsed.terms.length){const used=new Set(parsed.terms.map((item)=>item.taxonomy));for(const type of inScope)if(type.taxonomies.some((taxonomy)=>used.has(taxonomy)))askFor(type.key,'manageTerms')}

  const existingEntries=[...corpus.entryRows as EntryConflictRow[]]
  const listedIds=new Set(existingEntries.map((row)=>row.id)),newEntryIds=parsed.entries.map((item)=>item.id).filter((id)=>!listedIds.has(id))
  if(newEntryIds.length)existingEntries.push(...await execRowsForList<EntryConflictRow>(tx,newEntryIds,(list)=>sql`SELECT id,type,slug,author,status,visibility FROM content_entries WHERE id IN (${list})`))
  const entryById=new Map(existingEntries.map((row)=>[row.id,row])),entryByPath=new Map(existingEntries.map((row)=>[`${row.type}:${row.slug}`,row]))
  const statusPublished=new Map<string,boolean>()
  for(const row of currentStatuses){try{statusPublished.set(row.key,normalizeContentStatusDefinition((typeof row.definition==='string'?JSON.parse(row.definition):row.definition) as ContentStatusDefinition).published)}catch{fail('integrity','destination status definition is malformed')}}
  const entryConflictSources=new Set<string>(),moving:EntryConflictRow[]=[]
  for(const item of parsed.entries){
    const mappedType=mappings[`type:${item.type}`]??item.type,byId=entryById.get(item.id),byPath=entryByPath.get(`${mappedType}:${item.slug}`),existing=byId??byPath
    if(byId&&!scope.typeKeys.includes(byId.type)){conflicts.push(conflict('entry-conflict',`entry ${item.id} belongs to a content type outside this import`,`entry:${item.id}`));continue}
    if(byId&&byPath&&byId.id!==byPath.id){conflicts.push(conflict('entry-conflict-ambiguous',`entry ${item.id} collides by both id and type/slug`,`entry:${item.id}`));continue}
    const importedStatus=parsed.statuses.find((status)=>status.key===item.status)!
    if(existing){entryConflictSources.add(item.id);if(input.conflictPolicy==='reject')conflicts.push(conflict('entry-conflict',`entry ${item.id} conflicts with destination entry ${existing.id}`,`entry:${item.id}`));else mappings[`entry:${item.id}`]=existing.id;if(input.conflictPolicy==='mappedReplacement'){if(existing.type!==mappedType)moving.push(existing);addBranch(branches,existing.type,...authorityForExistingEntry(existing,statusPublished.get(existing.status)===true,actor));addBranch(branches,item.type,...authorityForImportedEntry(item,importedStatus,actor,'replace'))}}
    else addBranch(branches,item.type,...authorityForImportedEntry(item,importedStatus,actor,'create'))
  }

  // The versions of an entry move with it to its new type, and the rights of that type count for them from then on.
  const withPassword=moving.length?new Set((await execRowsForList<{id:string}>(tx,moving.map((row)=>row.id),(list)=>sql`SELECT entry_id AS id FROM content_password_credentials WHERE entry_id IN (${list})`)).map((row)=>row.id)):new Set<string>()
  for(const row of moving)if(withPassword.has(row.id))addBranch(branches,row.type,'readProtected')

  // Entries are bound to one version of their type and status. A new version leaves every entry behind that the import does not write.
  const rewritten=new Set(parsed.entries.map((item)=>mappings[`entry:${item.id}`]??item.id)),leftBehind=(entries:readonly {id:string}[])=>new Set(entries.filter((entry)=>!rewritten.has(entry.id)).map((entry)=>entry.id)).size
  for(const item of changedStatuses){const count=currentStatusByKey.get(item.key)!.canonicalHash===item.canonicalHash?0:leftBehind(shared.entries.filter((entry)=>entry.status===item.key));if(count)conflicts.push(conflict('status-in-use',`status ${item.key} would change for ${count} entries that are not part of this import`,`status:${item.key}`))}
  for(const item of changedTypes){const count=leftBehind(existingEntries.filter((entry)=>entry.type===item.key));if(count)conflicts.push(conflict('type-in-use',`type ${item.key} would change for ${count} entries that are not part of this import`,`type:${item.key}`))}

  const existingRevisions=parsed.revisions.length?await execRowsForList<RevisionConflictRow>(tx,parsed.revisions.map((item)=>item.id),(list)=>sql`SELECT id,entry_id AS "entryId" FROM content_revisions WHERE id IN (${list})`):[]
  const revisionIds=new Set(existingRevisions.map((row)=>row.id))
  for(const item of parsed.revisions){
    if(revisionIds.has(item.id)){if(input.conflictPolicy==='reject')conflicts.push(conflict('revision-conflict',`revision ${item.id} already exists`,`revision:${item.id}`));else if(input.conflictPolicy==='mappedReplacement')mappings[`revision:${item.id}`]=await deterministicUuid('revision',item.id,parsed.manifestHash)}
    if(input.conflictPolicy==='preserve'&&entryConflictSources.has(item.entryId))continue
  }
  const frozenMappings=Object.freeze({...mappings}) as ContentImportMappings
  const destination=await hashDestinationCorpus(corpus.own)
  const requiredAuthority=stableAuthority([...branches].map(([typeKey,set])=>({typeKey,branches:[...set]})))
  const policy=await assertImportAuthorized(tx,actor,authorization,'plan',{scope,requiredAuthority})
  if(policy!==firstPolicy)fail('authorization','import scope is unavailable')
  const protectedEntries=parsed.entries.filter((item)=>item.passwordProtected).length
  const counts=Object.freeze({types:parsed.types.length,statuses:parsed.statuses.length,taxonomies:parsed.taxonomies.length,terms:parsed.terms.length,entries:parsed.entries.length,revisions:parsed.revisions.length,...(protectedEntries?{locked:protectedEntries}:{})})
  const rest:Omit<ContentImportPlan,'planHash'>={manifestHash:parsed.manifestHash,destinationCorpusVersion:destination,authorizationPolicyVersion:policy,scope,conflictPolicy:input.conflictPolicy,requiredAuthority,counts,mappings:frozenMappings,conflicts:Object.freeze(conflicts),estimatedBytes:bytes.byteLength}
  return {plan:Object.freeze({planHash:await canonicalContentMigrationHash(planMaterial(rest)),...rest}),corpus:corpus.own}
}

function authorizationInputFromPlan(plan:ContentImportPlan):ContentImportAuthorizationInput{return Object.freeze({scope:plan.scope,requiredAuthority:plan.requiredAuthority,expectedPolicyVersion:plan.authorizationPolicyVersion})}
function authorizationInputFromCommand(command:ContentImportCommand):ContentImportAuthorizationInput{return Object.freeze({scope:stableScope(command.scope),requiredAuthority:stableAuthority(command.requiredAuthority),expectedPolicyVersion:command.expectedAuthorizationPolicyVersion})}
async function canonicalCommandHash(kind:'start'|ContentImportCommandKind,sessionId:string|null,actor:Actor,value:unknown):Promise<string>{return canonicalContentMigrationHash(schemaValue({kind,sessionId,principalScope:principalScope(actor),value}))}
async function parsedBundleObject(bundle:ContentExportBundle):Promise<ParsedBundle>{const bytes=new TextEncoder().encode(JSON.stringify(bundle));return parseBundle(bytes,bundleLimits(bundle))}
async function revalidatePlan(tx:ContentTransaction,actor:Actor,authorization:ContentImportAuthorization,bundle:ContentExportBundle,expected:ContentImportPlan):Promise<void>{await assertPlanHash(expected);const current=await planContentImport(tx,actor,authorization,bundle,{scope:expected.scope,conflictPolicy:expected.conflictPolicy});if(current.planHash!==expected.planHash||current.destinationCorpusVersion!==expected.destinationCorpusVersion||current.manifestHash!==expected.manifestHash)fail('stale-plan','destination corpus or plan evidence changed')}

export async function startContentImport(tx:ContentTransaction,actor:Actor,journal:ContentImportJournal,authorization:ContentImportAuthorization,bundle:ContentExportBundle,input:{plan:ContentImportPlan;staging:ContentImportStaging;operationId:string}):Promise<ContentImportSession>{
  assertActiveContentTransaction(tx);await assertPlanHash(input.plan);const operationId=boundedString(input.operationId,'operationId',256),parsed=await parsedBundleObject(bundle);if(parsed.manifestHash!==input.plan.manifestHash)fail('stale-plan','bundle manifest differs from plan');if(input.plan.conflicts.length>0)fail('conflict','import plan contains unresolved conflicts')
  const authInput=authorizationInputFromPlan(input.plan),policy=await assertImportAuthorized(tx,actor,authorization,'start',authInput);if(policy!==input.plan.authorizationPolicyVersion)fail('authorization','import scope is unavailable')
  const currentCorpus=await destinationCorpusVersion(tx,input.plan.scope),startHash=await canonicalCommandHash('start',null,actor,{manifestHash:parsed.manifestHash,plan:input.plan,staging:input.staging,authorizationInput:authInput,currentPolicyVersion:policy,destinationCorpusVersion:currentCorpus})
  const claim=await journal.claimStart(tx,actor,authInput,authorization,operationId,startHash);if(claim.kind==='conflict')fail('conflict','operation id was already used for another import start');if(claim.kind==='replay')return claim.session
  if(currentCorpus!==input.plan.destinationCorpusVersion)fail('stale-plan','destination corpus changed after planning');await revalidatePlan(tx,actor,authorization,bundle,input.plan)
  return journal.create(input.plan,input.staging,actor,operationId,tx)
}

/** Prepare a content-import start for one host-owned atomic D1 batch. */
export async function prepareStartContentImportD1(
  db:ContentImportD1PreparationDb,
  actor:Actor,
  authorization:ContentImportAuthorization,
  bundle:ContentExportBundle,
  input:{readonly plan:ContentImportPlan;readonly staging:ContentImportStaging;readonly operationId:string},
):Promise<D1PreparedContribution<ContentImportSession>>{
  assertD1Scope(input.plan.scope)
  await assertPlanHash(input.plan)
  const operationId=boundedString(input.operationId,'operationId',256)
  const parsed=await parsedBundleObject(bundle)
  if(parsed.manifestHash!==input.plan.manifestHash)fail('stale-plan','bundle manifest differs from plan')
  if(input.plan.conflicts.length>0)fail('conflict','import plan contains unresolved conflicts')
  if(input.staging.visibility!=='hiddenUntilPublish')fail('validation','unsupported staging visibility','staging.visibility')
  const id=uuid(input.staging.hostSessionId,'staging.hostSessionId')
  const authInput=authorizationInputFromPlan(input.plan)
  const policy=await assertImportAuthorized(db,actor,authorization,'start',authInput)
  if(policy!==input.plan.authorizationPolicyVersion)fail('authorization','import scope is unavailable')
  const {plan:derived,corpus:destinationSnapshot}=await derivePlan(db,actor,authorization,bundle,{scope:input.plan.scope,conflictPolicy:input.plan.conflictPolicy}),currentCorpus=derived.destinationCorpusVersion
  if(currentCorpus!==input.plan.destinationCorpusVersion)fail('stale-plan','destination corpus changed after planning')
  if(derived.planHash!==input.plan.planHash)fail('stale-plan','the plan is not the one for this bundle')
  const startHash=await canonicalCommandHash('start',null,actor,{manifestHash:parsed.manifestHash,plan:input.plan,staging:input.staging,authorizationInput:authInput,currentPolicyVersion:policy,destinationCorpusVersion:currentCorpus})
  const receiptEvidence=await readReceiptEvidence(db,operationId),receipt=receiptEvidence?.receipt
  if(receipt&&receiptEvidence){
    if(receipt.kind!=='start'||receipt.commandHash!==startHash||receipt.principalScope!==principalScope(actor)||receipt.session.id!==id)fail('conflict','operation id was already used for another import start')
    const persisted=required(await readJournalRow(db,id),'integrity','committed start receipt has no import journal')
    const session=sessionFromRow(persisted)
    if(JSON.stringify(session)!==JSON.stringify(receipt.session))fail('integrity','committed start receipt and import journal differ')
    const guard=prepareExactReplayGuard(db,operationId,'start',receiptEvidence,persisted,session)
    return Object.freeze({items:Object.freeze([guard]) as readonly [typeof guard],result:session})
  }
  assertD1CorpusCountGuardBindBudget(destinationSnapshot)
  const corpusGuards = planD1CorpusGuards(destinationSnapshot)
  assertD1StatementBudget('start', corpusGuards.count + 6)
  const session:ContentImportSession=Object.freeze({id,planHash:input.plan.planHash,manifestHash:input.plan.manifestHash,state:'validated',staging:Object.freeze({...input.staging,hostSessionId:id}),scope:input.plan.scope,conflictPolicy:input.plan.conflictPolicy,requiredAuthority:input.plan.requiredAuthority,authorizationPolicyVersion:input.plan.authorizationPolicyVersion,destinationCorpusVersion:input.plan.destinationCorpusVersion,mappings:input.plan.mappings,appliedBatches:0,journalVersion:'0',nextSection:'type',nextOffset:0})
  const now=new Date().toISOString(),receiptId=crypto.randomUUID(),scope=principalScope(actor)
  const pendingPayload=JSON.stringify(schemaValue({kind:'start',commandHash:startHash,principalScope:scope}))
  const journalPayload=JSON.stringify(schemaValue({session,batches:[],plan:input.plan,staging:input.staging,authorizationInput:authInput,destinationCorpusVersion:currentCorpus,preflightDestinationCorpusSnapshot:destinationSnapshot}))
  const committedPayload=JSON.stringify(schemaValue({kind:'start',commandHash:startHash,principalScope:scope,session}))
  const claim=db.prepare(sql`INSERT INTO content_lifecycle_journal (id,operation_id,kind,state,payload,created_at,updated_at) VALUES (${receiptId},${operationId},'content:import:start','pending',${pendingPayload},${now},${now})`)
  const claimGuard=db.prepare(d1AssertPreviousChanges(1))
  const create=db.prepare(sql`INSERT INTO content_import_journal (import_id,host_session_id,manifest_hash,plan_hash,state,version,next_section,next_offset,payload,created_at,updated_at) VALUES (${id},${id},${input.plan.manifestHash},${input.plan.planHash},'validated',0,'type',0,${journalPayload},${now},${now})`)
  const createGuard=db.prepare(d1AssertPreviousChanges(1))
  const complete=db.prepare(sql`UPDATE content_lifecycle_journal SET state='committed',payload=${committedPayload},updated_at=${now} WHERE operation_id=${operationId} AND kind='content:import:start' AND state='pending' AND payload=${pendingPayload}`)
  const completeGuard=db.prepare(d1AssertPreviousChanges(1))
  return Object.freeze({items:Object.freeze([...corpusGuards.prepare(db),claim,claimGuard,create,createGuard,complete,completeGuard]) as unknown as unknown as readonly [D1BatchItem,...D1BatchItem[]],result:session})
}

/** Prepare a read-only staged-state guard for one host-owned atomic D1 batch. */
export async function prepareStagedContentImportGuardD1(
  db:ContentImportD1PreparationDb,
  actor:Actor,
  authorization:ContentImportAuthorization,
  sessionIdInput:string,
  command:ContentImportCommand,
):Promise<D1PreparedContribution<ContentImportSession>>{
  assertD1Scope(command.scope)
  const sessionId=uuid(sessionIdInput,'sessionId')
  boundedString(command.operationId,'operationId',256)
  boundedString(command.expectedPlanHash,'expectedPlanHash',128)
  boundedString(command.expectedManifestHash,'expectedManifestHash',128)
  const expectedVersion=Number(command.expectedJournalVersion)
  if(!Number.isSafeInteger(expectedVersion)||expectedVersion<0)fail('validation','expectedJournalVersion is invalid','expectedJournalVersion')
  if(command.expectedSection!==null)fail('stale-journal','staged import must have a terminal section coordinate')
  if(!Number.isSafeInteger(command.expectedOffset)||command.expectedOffset!==0)fail('stale-journal','staged import must have a terminal offset coordinate')
  const authInput=authorizationInputFromCommand(command)
  const policy=await assertImportAuthorized(db,actor,authorization,'resume',authInput)
  if(policy!==command.expectedAuthorizationPolicyVersion)fail('authorization','import scope is unavailable')

  const row=required(await readJournalRow(db,sessionId),'authorization','import session is unavailable')
  const payload=rowJson(row.payload),session=sessionFromRow(row),storedSession=payload.session,storedPlan=payload.plan as ContentImportPlan|undefined
  if(!sameScope(session.scope,authInput.scope)||!sameAuthority(session.requiredAuthority,authInput.requiredAuthority)||session.authorizationPolicyVersion!==policy)fail('authorization','import session is unavailable')
  if(session.planHash!==command.expectedPlanHash||session.manifestHash!==command.expectedManifestHash)fail('stale-plan','command plan evidence differs from session')
  if(session.journalVersion!==command.expectedJournalVersion||session.nextSection!==null||session.nextOffset!==0)fail('stale-journal','journal coordinate changed')
  if(session.state!=='staged')fail('stale-journal','import is not staged')
  if(session.staging.visibility!=='hiddenUntilPublish'||session.staging.hostSessionId!==String(row.hostSessionId))fail('integrity','staging identity differs from journal')
  if(!storedPlan||typeof storedPlan!=='object')fail('integrity','import journal has no retained plan evidence')
  const retainedPlan=storedPlan as ContentImportPlan
  await assertPlanHash(retainedPlan)
  if(retainedPlan.planHash!==session.planHash||retainedPlan.manifestHash!==session.manifestHash||!sameScope(retainedPlan.scope,session.scope)||!sameAuthority(retainedPlan.requiredAuthority,session.requiredAuthority)||retainedPlan.authorizationPolicyVersion!==session.authorizationPolicyVersion||retainedPlan.destinationCorpusVersion!==session.destinationCorpusVersion)fail('integrity','retained plan evidence differs from session')
  if(JSON.stringify(schemaValue(storedSession,'journal.session'))!==JSON.stringify(schemaValue(session,'session')))fail('integrity','retained session evidence differs from journal')
  const batches=Array.isArray(payload.batches)?payload.batches as {batch:number;beforeImage:ContentSchemaValue}[]:[]
  if(batches.length!==session.appliedBatches||batches.some((item,index)=>item.batch!==index))fail('integrity','import batch ledger is not contiguous')
  for(const item of batches)void stagedBatchFromValue(item.beforeImage)
  const exactPayload=typeof row.payload==='string'?row.payload:JSON.stringify(row.payload)
  const guard=db.prepare(sql`SELECT CASE WHEN EXISTS (SELECT 1 FROM content_import_journal WHERE import_id=${sessionId} AND host_session_id=${session.staging.hostSessionId} AND plan_hash=${session.planHash} AND manifest_hash=${session.manifestHash} AND state='staged' AND version=${expectedVersion} AND next_section IS NULL AND next_offset=0 AND payload=${exactPayload}) THEN 1 ELSE json_extract('not-json','$') END AS ok`)
  return Object.freeze({items:Object.freeze([guard]) as readonly [typeof guard],result:session})
}

function sectionItems(parsed:ParsedBundle,section:ContentImportSection):readonly unknown[]{switch(section){case'type':return parsed.types;case'status':return parsed.statuses;case'taxonomy':return parsed.taxonomies;case'term':return [...parsed.terms].sort((a,b)=>a.depth-b.depth||a.id.localeCompare(b.id));case'entry':return sortEntriesParentFirst(parsed.entries);case'revision':return [...parsed.revisions].sort((a,b)=>a.entryId.localeCompare(b.entryId)||a.seq-b.seq||a.id.localeCompare(b.id))}}
function sortEntriesParentFirst(entries:readonly EntryItem[]):readonly EntryItem[]{const byId=new Map(entries.map((item)=>[item.id,item])),depthCache=new Map<string,number>();const depth=(item:EntryItem):number=>{const cached=depthCache.get(item.id);if(cached!==undefined)return cached;const result=item.parentId===null?0:depth(byId.get(item.parentId)!)+1;depthCache.set(item.id,result);return result};return Object.freeze([...entries].sort((a,b)=>depth(a)-depth(b)||a.id.localeCompare(b.id)))}
function nextCoordinate(parsed:ParsedBundle,current:ContentImportSection,offset:number,batchSize:number):{section:ContentImportSection|null;offset:number}{const order:readonly ContentImportSection[]=['type','status','taxonomy','term','entry','revision'];const items=sectionItems(parsed,current);if(offset<items.length)return {section:current,offset};let index=order.indexOf(current)+1;while(index<order.length){const section=order[index]!;if(sectionItems(parsed,section).length>0)return {section,offset:0};index++}return {section:null,offset:0}}

interface StagedBatch {section:ContentImportSection;offset:number;mutations:readonly ContentSchemaValue[]}
type DefinitionBeforeImage = { current: ContentSchemaValue | null; versions: readonly ContentSchemaValue[] }
type ReadDefinitionBeforeImage = (kind: 'type' | 'status', key: string) => DefinitionBeforeImage | undefined

function capturedDefinitionBeforeImages(corpus: Awaited<ReturnType<typeof readDestinationCorpusEvidence>>): ReadDefinitionBeforeImage {
  const types = new Map(corpus.typeRows.map(row => [String(row.key), row]))
  const statuses = new Map(corpus.statusRows.map(row => [String(row.key), row]))
  const coveredTypes = new Set(corpus.snapshot.mappedTypeKeys)
  const versions = new Map<string, ContentSchemaValue[]>()
  for (const row of corpus.versionRows) {
    const identity = `${row.kind}:${row.key}`
    const observed = schemaValue(row)
    const history = versions.get(identity)
    if (history) history.push(observed)
    else versions.set(identity, [observed])
  }
  return (kind, key) => {
    // An absent status may have immutable history outside the captured status set.
    if (kind === 'type' ? !coveredTypes.has(key) : !statuses.has(key)) return undefined
    const current = (kind === 'type' ? types : statuses).get(key)
    return { current: current ? schemaValue(current) : null, versions: versions.get(`${kind}:${key}`) ?? [] }
  }
}

function d1DefinitionBeforeImagePredicate(kind: 'type' | 'status', mutations: readonly ContentSchemaValue[]): SQLWrapper {
  const keys: string[] = []
  const currents: ContentSchemaValue[] = []
  const versions: ContentSchemaValue[] = []
  for (const mutation of mutations) {
    const row = plain(mutation, 'staged.definition')
    const before = plain(row.before, 'staged.definition.before')
    keys.push(String(row.destKey))
    if (before.current !== null) currents.push(schemaValue(before.current))
    for (const version of before.versions as readonly ContentSchemaValue[]) versions.push(version)
  }
  const keysJson = JSON.stringify([...new Set(keys)])
  const table = sql.identifier(kind === 'type' ? 'content_type_definitions' : 'content_status_definitions')
  const current = d1ExactJsonSet(currents, sql`SELECT json_object('key', key, 'origin', origin, 'version', version,
    'active', active, 'currentRevision', current_revision, 'canonicalHash', canonical_hash, 'definition', definition,
    'shadowedDbVersion', shadowed_db_version, 'hostSessionId', host_session_id, 'createdAt', created_at, 'updatedAt', updated_at)
    FROM ${table} WHERE key IN (SELECT value FROM json_each(${keysJson}))`)
  const history = d1ExactJsonSet(versions, sql`SELECT json_object('kind', definition_kind, 'key', definition_key,
    'revision', revision, 'canonicalHash', canonical_hash, 'definition', definition, 'origin', origin,
    'hostSessionId', host_session_id, 'createdAt', created_at) FROM content_definition_versions
    WHERE definition_kind = ${kind} AND definition_key IN (SELECT value FROM json_each(${keysJson}))`)
  const predicate = sql`${current} AND ${history}`
  const { params } = d1Dialect.sqlToQuery(predicate)
  if (params.some(value => !d1BindingFits(value))) fail('limit', 'definition before-image exceeds the D1 bound value limit', 'd1BindingBytes')
  return predicate
}

async function currentDefinitionSnapshot(tx:ContentImportReadDb,kind:'type'|'status',keyValue:string):Promise<DefinitionBeforeImage>{
  const currentRows=kind==='type'
    ?await execRows<Record<string,unknown>>(tx,sql`SELECT ${importCurrentDefinitionColumns} FROM content_type_definitions WHERE key=${keyValue}`)
    :await execRows<Record<string,unknown>>(tx,sql`SELECT ${importCurrentDefinitionColumns} FROM content_status_definitions WHERE key=${keyValue}`)
  const versions=await execRows<Record<string,unknown>>(tx,sql`SELECT ${importDefinitionVersionColumns} FROM content_definition_versions WHERE definition_kind=${kind} AND definition_key=${keyValue} ORDER BY revision`)
  return {current:currentRows[0]?schemaValue(currentRows[0]):null,versions:Object.freeze(versions.map((row)=>schemaValue(row)))}
}
async function mappedTypeItem(item:TypeItem,mappings:ContentImportMappings):Promise<ContentSchemaValue>{const definition=mappedTypeDefinition(item,mappings),canonicalHash=await canonicalContentMigrationHash(definition),versions=[] as ContentSchemaValue[];for(const version of item.versions){const mapped=normalizeContentTypeDefinition({...version.definition,key:mappings[`type:${item.key}`]??item.key,statusKeys:version.definition.statusKeys?.map((key)=>mappings[`status:${key}`]??key),taxonomies:version.definition.taxonomies.map((key)=>mappings[`taxonomy:${key}`]??key)}),revision=mappedDefinitionRevision(mappings,'type',item.key,version.revision);versions.push(schemaValue({revision,canonicalHash:await canonicalContentMigrationHash(mapped),definition:mapped,origin:'import',createdAt:version.createdAt}))}return schemaValue({key:mappings[`type:${item.key}`]??item.key,origin:'import',version:item.version,revision:mappedDefinitionRevision(mappings,'type',item.key,item.revision),active:item.active,canonicalHash,definition,versions})}
async function mappedStatusItem(item:StatusItem,mappings:ContentImportMappings):Promise<ContentSchemaValue>{const definition=mappedStatusDefinition(item,mappings),canonicalHash=await canonicalContentMigrationHash(definition),versions=[] as ContentSchemaValue[];for(const version of item.versions){const mapped=normalizeContentStatusDefinition({...version.definition,key:mappings[`status:${item.key}`]??item.key}),revision=mappedDefinitionRevision(mappings,'status',item.key,version.revision);versions.push(schemaValue({revision,canonicalHash:await canonicalContentMigrationHash(mapped),definition:mapped,origin:'import',createdAt:version.createdAt}))}return schemaValue({key:mappings[`status:${item.key}`]??item.key,origin:'import',version:item.version,revision:mappedDefinitionRevision(mappings,'status',item.key,item.revision),active:item.active,canonicalHash,definition,versions})}


export interface ContentImportDependencies {
  /** Cleans the HTML of entries and their versions, as it does for createContentEntry. Without it, a body with HTML is refused. */
  readonly sanitize: Sanitize
  /** `validateMediaRef` checks the picture of each imported entry, as it does for createContentEntry. Required when an entry has one. */
  readonly capabilities?: ContentCapabilityAdapters
}
/** An entry that is kept is not written, so its picture is not checked. */
async function assertPictureAllowed(mutation: ContentSchemaValue, deps: ContentImportDependencies | undefined, actor: Actor): Promise<void> {
  const { kind, action, destId, after } = plain(mutation, 'mutation')
  if (kind !== 'entry' || action === 'preserve') return
  const ref = plain(after, 'mutation.after').featuredMedia as ContentMediaRef | null
  if (ref === null) return
  if (!deps?.capabilities?.validateMediaRef) throw new ContentImportError('validation', 'a check for featured images is required', 'capabilities.validateMediaRef')
  try {
    await deps.capabilities.validateMediaRef(ref, actor)
  } catch (error) {
    throw Object.assign(new ContentImportError('validation', 'the featured image is not allowed', `entry:${String(destId)}`), { cause: error })
  }
}
function sanitizerOf(deps: ContentImportDependencies | undefined): Sanitize {
  const sanitize: Sanitize | undefined = deps?.sanitize
  // Text without a single tag is safe as it is.
  if (sanitize === undefined) return (text) => text.includes('<') ? fail('validation', 'an HTML sanitizer is required to import a body that has HTML', 'sanitize') : text
  if (typeof sanitize !== 'function') fail('validation', 'an HTML sanitizer must be a function', 'sanitize')
  return (html) => {
    const clean = sanitize(html)
    return typeof clean === 'string' ? clean : fail('integrity', 'the HTML sanitizer must return a string', 'sanitize')
  }
}
/** A version keeps the entry as it was, body included. */
function cleanSnapshot(snapshot: ContentSchemaValue, sanitize: Sanitize): ContentSchemaValue {
  if (typeof snapshot !== 'object' || snapshot === null || Array.isArray(snapshot)) return snapshot
  const { body, ...rest } = snapshot as Readonly<Record<string, ContentSchemaValue>>
  return typeof body === 'string' ? { ...rest, body: sanitize(body) } : snapshot
}

async function stageMutation(tx:ContentImportReadDb,session:ContentImportSession,section:ContentImportSection,raw:unknown,sanitize:Sanitize,definitionBeforeImage?:ReadDefinitionBeforeImage):Promise<ContentSchemaValue>{
  if(section==='type'){
    const item=raw as TypeItem,destKey=session.mappings[`type:${item.key}`]??item.key,before=definitionBeforeImage?.('type',destKey)??await currentDefinitionSnapshot(tx,'type',destKey),current=before.current===null?null:plain(before.current,'type.before.current'),mapped=plain(await mappedTypeItem(item,session.mappings),'type.after'),same=current!==null&&String(current.canonicalHash)===String(mapped.canonicalHash)&&boolValue(current.active)===boolValue(mapped.active),action:StagedAction=current===null?'create':session.conflictPolicy==='preserve'||same?'preserve':current.origin==='code'?'shadow':'replace',destinationVersion=current===null?1:action==='preserve'?Number(current.version):Number(current.version)+1
    return schemaValue({kind:'type',action,destKey,after:{...mapped,version:destinationVersion},before})
  }
  if(section==='status'){
    const item=raw as StatusItem,destKey=session.mappings[`status:${item.key}`]??item.key,before=definitionBeforeImage?.('status',destKey)??await currentDefinitionSnapshot(tx,'status',destKey),current=before.current===null?null:plain(before.current,'status.before.current'),mapped=plain(await mappedStatusItem(item,session.mappings),'status.after'),same=current!==null&&String(current.canonicalHash)===String(mapped.canonicalHash)&&boolValue(current.active)===boolValue(mapped.active),action:StagedAction=current===null?'create':session.conflictPolicy==='preserve'||same?'preserve':current.origin==='code'?'shadow':'replace',destinationVersion=current===null?1:action==='preserve'?Number(current.version):Number(current.version)+1
    return schemaValue({kind:'status',action,destKey,after:{...mapped,version:destinationVersion},before})
  }
  if(section==='taxonomy'){
    const item=raw as TaxonomyItem;return schemaValue({kind:'taxonomy',action:'noop',source:item,destKey:session.mappings[`taxonomy:${item.key}`]??item.key})
  }
  if(section==='term'){
    const item=raw as TermItem,destId=session.mappings[`term:${item.id}`]??item.id,destTaxonomy=session.mappings[`taxonomy:${item.taxonomy}`]??item.taxonomy,destParentId=item.parentId===null?null:(session.mappings[`term:${item.parentId}`]??item.parentId)
    const rows=await execRows<Record<string,unknown>>(tx,sql`SELECT id,taxonomy,slug,name,parent_id AS "parentId",depth,created_at AS "createdAt",host_session_id AS "hostSessionId" FROM content_terms WHERE id=${destId}`),before=rows[0]?schemaValue(rows[0]):null,action=before===null?'create':session.conflictPolicy==='preserve'?'preserve':'replace'
    if(rows[0]&&String(rows[0].taxonomy)!==destTaxonomy)fail('conflict','a term of this import belongs to another taxonomy',`term:${item.id}`)
    return schemaValue({kind:'term',action,destId,after:{id:destId,taxonomy:destTaxonomy,slug:item.slug,name:item.name,parentId:destParentId,depth:item.depth,createdAt:item.createdAt},before})
  }
  if(section==='entry'){
    const item=raw as EntryItem,destId=session.mappings[`entry:${item.id}`]??item.id,destType=session.mappings[`type:${item.type}`]??item.type,destStatus=session.mappings[`status:${item.status}`]??item.status,destParentId=item.parentId===null?null:(session.mappings[`entry:${item.parentId}`]??item.parentId),destTermIds=item.termIds.map((id)=>session.mappings[`term:${id}`]??id)
    const rows=await execRows<Record<string,unknown>>(tx,sql`SELECT id,slug,type,title,body,status,visibility,published_at AS "publishedAt",author,created_at AS "createdAt",updated_at AS "updatedAt",parent_id AS "parentId",menu_order AS "menuOrder",template_key AS "templateKey",excerpt,featured_media AS "featuredMedia",comment_status AS "commentStatus",ping_status AS "pingStatus",sticky,format,deleted_at AS "deletedAt",last_edited_by AS "lastEditedBy",type_definition_revision AS "typeDefinitionRevision",status_definition_revision AS "statusDefinitionRevision",host_session_id AS "hostSessionId",EXISTS (SELECT 1 FROM content_password_credentials c WHERE c.entry_id=content_entries.id) AS "hasPassword" FROM content_entries WHERE id=${destId}`),{hasPassword,...existing}=rows[0]??{},before=rows[0]?schemaValue(existing):null,visibility=item.passwordProtected&&!boolValue(hasPassword)?'private':item.visibility
    if(before!==null&&!session.scope.typeKeys.includes(String(existing.type)))fail('conflict','an entry of this import belongs to a content type outside its scope',`entry:${item.id}`)
    const beforeTerms=before===null?[]:await execRows<{termId:string}>(tx,sql`SELECT term_id AS "termId" FROM content_entry_terms WHERE entry_id=${destId} ORDER BY term_id`),action=before===null?'create':session.conflictPolicy==='preserve'?'preserve':'replace'
    return schemaValue({kind:'entry',action,destId,after:{id:destId,slug:item.slug,type:destType,title:item.title,body:sanitize(item.body),status:destStatus,visibility,publishedAt:item.publishedAt,author:item.author,createdAt:item.createdAt,updatedAt:item.updatedAt,parentId:destParentId,menuOrder:item.menuOrder,templateKey:item.templateKey,excerpt:item.excerpt,featuredMedia:item.featuredMedia,commentStatus:item.commentStatus,pingStatus:item.pingStatus,sticky:item.sticky,format:item.format,deletedAt:item.deletedAt,lastEditedBy:item.lastEditedBy,typeDefinitionRevision:mappedDefinitionRevision(session.mappings,'type',item.type,item.typeDefinitionRevision),statusDefinitionRevision:mappedDefinitionRevision(session.mappings,'status',item.status,item.statusDefinitionRevision),termIds:destTermIds},before,beforeTermIds:beforeTerms.map((row)=>row.termId)})
  }
  const item=raw as RevisionItem,destId=session.mappings[`revision:${item.id}`]??item.id,destEntryId=session.mappings[`entry:${item.entryId}`]??item.entryId,destTermIds=item.termIds.map((id)=>session.mappings[`term:${id}`]??id)
  const entryExists=(await execRows<{id:string}>(tx,sql`SELECT id FROM content_entries WHERE id=${destEntryId}`))[0]!==undefined
  const rows=await execRows<Record<string,unknown>>(tx,sql`SELECT id,entry_id AS "entryId",seq,title,body,slug,type,term_ids AS "termIds",snapshot,editor,created_at AS "createdAt",host_session_id AS "hostSessionId" FROM content_revisions WHERE id=${destId}`),before=rows[0]?schemaValue(rows[0]):null
  const action=session.conflictPolicy==='preserve'&&entryExists?'preserve':before===null?'create':session.conflictPolicy==='preserve'?'preserve':'replace'
  return schemaValue({kind:'revision',action,destId,after:{id:destId,entryId:destEntryId,seq:item.seq,title:item.title,body:sanitize(item.body),slug:item.slug,type:session.mappings[`type:${item.type}`]??item.type,termIds:destTermIds,...(item.snapshot===undefined?{}:{snapshot:cleanSnapshot(item.snapshot,sanitize)}),editor:item.editor,createdAt:item.createdAt},before})
}

function stagedBatchFromValue(value:ContentSchemaValue):StagedBatch{const objectValue=plain(value,'stagedBatch'),rawSection=objectValue.section;if(rawSection!=='type'&&rawSection!=='status'&&rawSection!=='taxonomy'&&rawSection!=='term'&&rawSection!=='entry'&&rawSection!=='revision')throw new ContentImportError('integrity','staged batch section is invalid');const section:ContentImportSection=rawSection,offset=Number(objectValue.offset),rawMutations=objectValue.mutations;if(!Number.isSafeInteger(offset)||offset<0)fail('integrity','staged batch offset is invalid');if(!Array.isArray(rawMutations))throw new ContentImportError('integrity','staged batch mutations are invalid');return Object.freeze({section,offset,mutations:Object.freeze(rawMutations.map((item:unknown,index:number)=>schemaValue(item,`stagedBatch.mutations.${index}`)))})}

export async function resumeContentImport(tx:ContentTransaction,actor:Actor,journal:ContentImportJournal,authorization:ContentImportAuthorization,bundle:ContentExportBundle,sessionIdInput:string,command:ContentImportCommand,deps?:ContentImportDependencies):Promise<ContentImportSession>{
  const sanitize=sanitizerOf(deps)
  assertActiveContentTransaction(tx);const sessionId=boundedString(sessionIdInput,'sessionId',128),parsed=await parsedBundleObject(bundle);if(parsed.manifestHash!==command.expectedManifestHash)fail('stale-plan','bundle manifest differs from command');const commandHash=await canonicalCommandHash('resume',sessionId,actor,{command,bundleManifestHash:parsed.manifestHash}),claim=await journal.claimCommand(tx,sessionId,actor,'resume',command,commandHash,authorization)
  if(claim.kind==='conflict')throw new ContentImportError('conflict','operation id was already used for another import command');if(claim.kind==='replay')return claim.session
  const session=claim.session;if(!session)throw new ContentImportError('integrity','resume claim did not return session');if(session.state!=='validated'&&session.state!=='applying')fail('stale-journal','import is not resumable');if(session.nextSection===null)throw new ContentImportError('stale-journal','import is already staged');if(parsed.manifestHash!==session.manifestHash)fail('stale-plan','bundle manifest differs from session')
  const currentPlan=await planContentImport(tx,actor,authorization,bundle,{scope:session.scope,conflictPolicy:session.conflictPolicy});if(currentPlan.planHash!==session.planHash||currentPlan.destinationCorpusVersion!==session.destinationCorpusVersion)fail('stale-plan','destination corpus or plan evidence changed')
  if(await destinationCorpusVersion(tx,session.scope)!==session.destinationCorpusVersion)fail('stale-plan','destination corpus changed after planning')
  const section=session.nextSection,offset=session.nextOffset,batchSize=bundleLimits(bundle).batchSize,items=sectionItems(parsed,section),slice=items.slice(offset,offset+batchSize),mutations:ContentSchemaValue[]=[]
  for(const item of slice)mutations.push(await stageMutation(tx,session,section,item,sanitize))
  for(const mutation of mutations)await assertPictureAllowed(mutation,deps,actor)
  const next=nextCoordinate(parsed,section,offset+slice.length,batchSize),result:ContentImportSession=Object.freeze({...session,state:next.section===null?'staged':'applying',appliedBatches:session.appliedBatches+1,nextSection:next.section,nextOffset:next.offset})
  const batch:StagedBatch=Object.freeze({section,offset,mutations:Object.freeze(mutations)});await journal.recordBatch(sessionId,session.appliedBatches,schemaValue(batch),tx);await journal.completeCommand(tx,sessionId,'resume',command,commandHash,result);return result
}

/** Prepare one hidden content-import staging batch for a host-owned atomic D1 batch. */
export async function prepareResumeContentImportD1(
  db:ContentImportD1PreparationDb,
  actor:Actor,
  authorization:ContentImportAuthorization,
  bundle:ContentExportBundle,
  sessionIdInput:string,
  command:ContentImportCommand,
  deps?:ContentImportDependencies,
):Promise<D1PreparedContribution<ContentImportSession>>{
  const sanitize=sanitizerOf(deps)
  assertD1Scope(command.scope)
  const sessionId=boundedString(sessionIdInput,'sessionId',128),operationId=boundedString(command.operationId,'operationId',256),parsed=await parsedBundleObject(bundle)
  if(parsed.manifestHash!==command.expectedManifestHash)fail('stale-plan','bundle manifest differs from command')
  const authInput=authorizationInputFromCommand(command),policy=await assertImportAuthorized(db,actor,authorization,'resume',authInput)
  if(policy!==command.expectedAuthorizationPolicyVersion)fail('authorization','import scope is unavailable')
  const commandHash=await canonicalCommandHash('resume',sessionId,actor,{command,bundleManifestHash:parsed.manifestHash}),scope=principalScope(actor),receiptEvidence=await readReceiptEvidence(db,operationId),receipt=receiptEvidence?.receipt
  if(receipt&&receiptEvidence){
    if(receipt.kind!=='resume'||receipt.commandHash!==commandHash||receipt.principalScope!==scope||receipt.session.id!==sessionId)fail('conflict','operation id was already used for another import command')
    const persisted=required(await readJournalRow(db,sessionId),'integrity','committed resume receipt has no import journal')
    const session=sessionFromRow(persisted);if(JSON.stringify(session)!==JSON.stringify(receipt.session))fail('integrity','committed resume receipt and import journal differ')
    const guard=prepareExactReplayGuard(db,operationId,'resume',receiptEvidence,persisted,session)
    return Object.freeze({items:Object.freeze([guard]) as readonly [typeof guard],result:session})
  }
  const row=required(await readJournalRow(db,sessionId),'authorization','import session is unavailable')
  const session=sessionFromRow(row),payload=rowJson(row.payload),storedPlan=payload.plan as ContentImportPlan|undefined
  if(!sameScope(session.scope,authInput.scope)||!sameAuthority(session.requiredAuthority,authInput.requiredAuthority)||session.authorizationPolicyVersion!==policy)fail('authorization','import session is unavailable')
  if(session.planHash!==command.expectedPlanHash||session.manifestHash!==command.expectedManifestHash)fail('stale-plan','command plan evidence differs from session')
  if(session.journalVersion!==command.expectedJournalVersion||session.nextSection!==command.expectedSection||session.nextOffset!==command.expectedOffset)fail('stale-journal','journal coordinate changed')
  if(session.state!=='validated'&&session.state!=='applying')fail('stale-journal','import is not resumable');if(session.nextSection===null)fail('stale-journal','import is already staged')
  if(!storedPlan||typeof storedPlan!=='object')fail('integrity','import journal has no retained plan evidence');const retainedPlan=storedPlan as ContentImportPlan;await assertPlanHash(retainedPlan)
  if(retainedPlan.planHash!==session.planHash||retainedPlan.manifestHash!==session.manifestHash||!sameScope(retainedPlan.scope,session.scope)||retainedPlan.authorizationPolicyVersion!==session.authorizationPolicyVersion||retainedPlan.destinationCorpusVersion!==session.destinationCorpusVersion)fail('integrity','retained plan evidence differs from session')
  const batches=Array.isArray(payload.batches)?payload.batches as {batch:number;beforeImage:ContentSchemaValue}[]:[]
  if(batches.length!==session.appliedBatches||batches.some((item,index)=>item.batch!==index))fail('integrity','import batch ledger is not contiguous')
  for(const item of batches)void stagedBatchFromValue(item.beforeImage)
  const corpus = await readDestinationCorpusEvidence(db, session.scope)
  const destinationSnapshot = corpus.snapshot
  if(await hashDestinationCorpus(destinationSnapshot)!==session.destinationCorpusVersion)fail('stale-plan','destination corpus changed after planning')
  const section=session.nextSection;if(section===null)throw new ContentImportError('stale-journal','import is already staged');const offset=session.nextOffset,items=sectionItems(parsed,section),slice=items.slice(offset,offset+bundleLimits(bundle).batchSize),mutations:ContentSchemaValue[]=[]
  const definitionBeforeImage = section === 'type' || section === 'status' ? capturedDefinitionBeforeImages(corpus) : undefined
  for(const item of slice)mutations.push(await stageMutation(db,session,section,item,sanitize,definitionBeforeImage))
  for(const mutation of mutations)await assertPictureAllowed(mutation,deps,actor)
  const staged:StagedBatch=Object.freeze({section,offset,mutations:Object.freeze(mutations)}),ordinal=session.appliedBatches,next=nextCoordinate(parsed,section,offset+slice.length,bundleLimits(bundle).batchSize)
  const result:ContentImportSession=Object.freeze({...session,state:next.section===null?'staged':'applying',appliedBatches:ordinal+1,journalVersion:String(Number(session.journalVersion)+1),nextSection:next.section,nextOffset:next.offset})
  const nextPayload=JSON.stringify(schemaValue({...payload,preflightDestinationCorpusSnapshot:destinationSnapshot,session:result,batches:[...batches,{batch:ordinal,beforeImage:schemaValue(staged)}]})),pendingPayload=JSON.stringify(schemaValue({kind:'resume',commandHash,principalScope:scope})),committedPayload=JSON.stringify(schemaValue({kind:'resume',commandHash,principalScope:scope,session:result})),now=new Date().toISOString()
  assertD1CorpusCountGuardBindBudget(destinationSnapshot)
  const definitionBeforeImageGuard = section === 'type' || section === 'status'
    ? d1DefinitionBeforeImagePredicate(section, mutations)
    : undefined
  const corpusGuards = planD1CorpusGuards(destinationSnapshot, definitionBeforeImageGuard)
  assertD1StatementBudget('resume', corpusGuards.count + 8)
  const claim=db.prepare(sql`INSERT INTO content_lifecycle_journal (id,operation_id,kind,state,payload,created_at,updated_at) VALUES (${crypto.randomUUID()},${operationId},'content:import:resume','pending',${pendingPayload},${now},${now})`),claimGuard=db.prepare(d1AssertPreviousChanges(1))
  const sectionPredicate=session.nextSection===null?sql`next_section IS NULL`:sql`next_section=${session.nextSection}`
  const cas=db.prepare(sql`UPDATE content_import_journal SET state=${result.state},version=version+1,next_section=${result.nextSection},next_offset=${result.nextOffset},payload=${nextPayload},updated_at=${now} WHERE import_id=${sessionId} AND host_session_id=${session.staging.hostSessionId} AND plan_hash=${session.planHash} AND manifest_hash=${session.manifestHash} AND state=${session.state} AND version=${Number(session.journalVersion)} AND ${sectionPredicate} AND next_offset=${session.nextOffset} AND payload=${JSON.stringify(schemaValue(payload))}`),casGuard=db.prepare(d1AssertPreviousChanges(1))
  const ledgerOperationId=`${sessionId}:batch:${ordinal}`,ledgerPayload=JSON.stringify(schemaValue({sessionId,planHash:session.planHash,manifestHash:session.manifestHash,batch:ordinal,staged}))
  const append=db.prepare(sql`INSERT INTO content_lifecycle_journal (id,operation_id,kind,state,payload,created_at,updated_at) VALUES (${crypto.randomUUID()},${ledgerOperationId},'content:import:batch','committed',${ledgerPayload},${now},${now})`),appendGuard=db.prepare(d1AssertPreviousChanges(1))
  const complete=db.prepare(sql`UPDATE content_lifecycle_journal SET state='committed',payload=${committedPayload},updated_at=${now} WHERE operation_id=${operationId} AND kind='content:import:resume' AND state='pending' AND payload=${pendingPayload}`),completeGuard=db.prepare(d1AssertPreviousChanges(1))
  return Object.freeze({items:Object.freeze([...corpusGuards.prepare(db),claim,claimGuard,cas,casGuard,append,appendGuard,complete,completeGuard]) as unknown as unknown as readonly [D1BatchItem,...D1BatchItem[]],result})
}

type StagedAction='create'|'replace'|'preserve'|'shadow'|'noop'
interface ParsedMutation {kind:ContentImportSection;action:StagedAction;record:Record<string,unknown>}
function parseMutation(value:ContentSchemaValue):ParsedMutation{
  const record=plain(value,'mutation'),kind=record.kind,action=record.action
  if(kind!=='type'&&kind!=='status'&&kind!=='taxonomy'&&kind!=='term'&&kind!=='entry'&&kind!=='revision')throw new ContentImportError('integrity','staged mutation kind is invalid')
  if(action!=='create'&&action!=='replace'&&action!=='preserve'&&action!=='shadow'&&action!=='noop')throw new ContentImportError('integrity','staged mutation action is invalid')
  return {kind,action,record}
}
function mutationAfter(record:Record<string,unknown>):Record<string,unknown>{return plain(record.after,'mutation.after')}
function mutationBefore(record:Record<string,unknown>):ContentSchemaValue|null{const value=record.before;return value===null?null:schemaValue(value,'mutation.before')}
function boolValue(value:unknown):boolean{return value===true||value===1||value==='1'}
function nullableJson(value:unknown):string|null{return value===null||value===undefined?null:JSON.stringify(value)}
async function applyDefinitionMutation(tx:ContentTransaction,session:ContentImportSession,mutation:ParsedMutation):Promise<boolean>{
  if(mutation.kind!=='type'&&mutation.kind!=='status')return false
  const after=mutationAfter(mutation.record),keyValue=boundedString(after.key,'definition.key',128),revision=positive(Number(after.revision),'definition.revision'),version=positive(Number(after.version),'definition.version'),canonicalHash=boundedString(after.canonicalHash,'definition.canonicalHash',128),definition=plain(after.definition,'definition.definition'),versions=array(after.versions,'definition.versions',1000),now=new Date().toISOString()
  if(mutation.action==='preserve')return true
  for(let index=0;index<versions.length;index++){
    const row=plain(versions[index],`definition.versions.${index}`),rowRevision=positive(Number(row.revision),`definition.versions.${index}.revision`),rowHash=boundedString(row.canonicalHash,`definition.versions.${index}.canonicalHash`,128),rowDefinition=plain(row.definition,`definition.versions.${index}.definition`),createdAt=iso(row.createdAt,`definition.versions.${index}.createdAt`)
    await tx.execute(sql`INSERT INTO content_definition_versions (definition_kind,definition_key,revision,canonical_hash,definition,origin,host_session_id,created_at) VALUES (${mutation.kind},${keyValue},${rowRevision},${rowHash},${JSON.stringify(rowDefinition)},'import',${session.staging.hostSessionId},${createdAt}) ON CONFLICT (definition_kind,definition_key,revision) DO NOTHING`)
  }
  if(mutation.action==='shadow'){
    if(mutation.kind==='type')await tx.execute(sql`UPDATE content_type_definitions SET shadowed_db_version=${version},updated_at=${now} WHERE key=${keyValue} AND origin='code'`)
    else await tx.execute(sql`UPDATE content_status_definitions SET shadowed_db_version=${version},updated_at=${now} WHERE key=${keyValue} AND origin='code'`)
    return true
  }
  const active=boolValue(after.active)
  if(mutation.kind==='type')await tx.execute(sql`INSERT INTO content_type_definitions (key,origin,version,active,current_revision,canonical_hash,definition,shadowed_db_version,host_session_id,created_at,updated_at) VALUES (${keyValue},'import',${version},${active},${revision},${canonicalHash},${JSON.stringify(definition)},NULL,${session.staging.hostSessionId},${now},${now}) ON CONFLICT (key) DO UPDATE SET origin='import',version=EXCLUDED.version,active=EXCLUDED.active,current_revision=EXCLUDED.current_revision,canonical_hash=EXCLUDED.canonical_hash,definition=EXCLUDED.definition,shadowed_db_version=NULL,host_session_id=EXCLUDED.host_session_id,updated_at=EXCLUDED.updated_at`)
  else await tx.execute(sql`INSERT INTO content_status_definitions (key,origin,version,active,current_revision,canonical_hash,definition,shadowed_db_version,host_session_id,created_at,updated_at) VALUES (${keyValue},'import',${version},${active},${revision},${canonicalHash},${JSON.stringify(definition)},NULL,${session.staging.hostSessionId},${now},${now}) ON CONFLICT (key) DO UPDATE SET origin='import',version=EXCLUDED.version,active=EXCLUDED.active,current_revision=EXCLUDED.current_revision,canonical_hash=EXCLUDED.canonical_hash,definition=EXCLUDED.definition,shadowed_db_version=NULL,host_session_id=EXCLUDED.host_session_id,updated_at=EXCLUDED.updated_at`)
  return true
}

async function applyTermMutation(tx:ContentTransaction,session:ContentImportSession,mutation:ParsedMutation):Promise<boolean>{
  if(mutation.kind==='taxonomy')return true
  if(mutation.kind!=='term')return false
  if(mutation.action==='preserve')return true
  const after=mutationAfter(mutation.record),id=uuid(after.id,'term.id'),taxonomy=key(after.taxonomy,'term.taxonomy'),slug=boundedString(after.slug,'term.slug',256),name=boundedString(after.name,'term.name',512),parentId=after.parentId===null?null:uuid(after.parentId,'term.parentId'),depth=nonnegative(Number(after.depth),'term.depth'),createdAt=iso(after.createdAt,'term.createdAt')
  const written=await execRows<{id:string}>(tx,sql`INSERT INTO content_terms (id,taxonomy,slug,name,parent_id,depth,created_at,host_session_id) VALUES (${id},${taxonomy},${slug},${name},${parentId},${depth},${createdAt},${session.staging.hostSessionId}) ON CONFLICT (id) DO UPDATE SET slug=EXCLUDED.slug,name=EXCLUDED.name,parent_id=EXCLUDED.parent_id,depth=EXCLUDED.depth,host_session_id=EXCLUDED.host_session_id WHERE content_terms.taxonomy=EXCLUDED.taxonomy RETURNING id`)
  if(written.length!==1)fail('conflict','a term of this import belongs to another taxonomy',`term:${id}`)
  return true
}
async function applyEntryMutation(tx:ContentTransaction,session:ContentImportSession,mutation:ParsedMutation):Promise<boolean>{
  if(mutation.kind!=='entry')return false
  if(mutation.action==='preserve')return true
  const after=mutationAfter(mutation.record),id=uuid(after.id,'entry.id'),slug=boundedString(after.slug,'entry.slug',256),type=key(after.type,'entry.type'),title=typeof after.title==='string'?after.title:fail('integrity','staged entry title is invalid'),body=typeof after.body==='string'?after.body:fail('integrity','staged entry body is invalid'),status=key(after.status,'entry.status'),visibility=after.visibility,author=boundedString(after.author,'entry.author',512),createdAt=iso(after.createdAt,'entry.createdAt'),updatedAt=iso(after.updatedAt,'entry.updatedAt'),parentId=after.parentId===null?null:uuid(after.parentId,'entry.parentId'),menuOrder=nonnegative(Number(after.menuOrder),'entry.menuOrder'),templateKey=after.templateKey===null?null:boundedString(after.templateKey,'entry.templateKey',256),excerpt=typeof after.excerpt==='string'?after.excerpt:fail('integrity','staged entry excerpt is invalid'),commentStatus=after.commentStatus,pingStatus=after.pingStatus,sticky=after.sticky,lastEditedBy=boundedString(after.lastEditedBy,'entry.lastEditedBy',512),typeRevision=positive(Number(after.typeDefinitionRevision),'entry.typeDefinitionRevision'),statusRevision=positive(Number(after.statusDefinitionRevision),'entry.statusDefinitionRevision'),termIds=array(after.termIds,'entry.termIds',10000).map((value,index)=>uuid(value,`entry.termIds.${index}`))
  if(visibility!=='public'&&visibility!=='private'&&visibility!=='members')fail('integrity','staged entry visibility is invalid');if(commentStatus!=='open'&&commentStatus!=='closed')fail('integrity','staged entry comment status is invalid');if(pingStatus!=='open'&&pingStatus!=='closed')fail('integrity','staged entry ping status is invalid');if(typeof sticky!=='boolean')fail('integrity','staged entry sticky value is invalid')
  const publishedAt=after.publishedAt===null?null:iso(after.publishedAt,'entry.publishedAt'),deletedAt=after.deletedAt===null?null:iso(after.deletedAt,'entry.deletedAt'),format=after.format===null?null:boundedString(after.format,'entry.format',128),featuredMedia=nullableJson(after.featuredMedia)
  const written=await execRows<{id:string}>(tx,sql`INSERT INTO content_entries (id,slug,type,title,body,status,visibility,published_at,author,created_at,updated_at,parent_id,menu_order,template_key,excerpt,featured_media,comment_status,ping_status,sticky,format,deleted_at,last_edited_by,type_definition_revision,status_definition_revision,host_session_id) VALUES (${id},${slug},${type},${title},${body},${status},${visibility},${publishedAt},${author},${createdAt},${updatedAt},${parentId},${menuOrder},${templateKey},${excerpt},${featuredMedia},${commentStatus},${pingStatus},${sticky},${format},${deletedAt},${lastEditedBy},${typeRevision},${statusRevision},${session.staging.hostSessionId}) ON CONFLICT (id) DO UPDATE SET slug=EXCLUDED.slug,type=EXCLUDED.type,title=EXCLUDED.title,body=EXCLUDED.body,status=EXCLUDED.status,visibility=EXCLUDED.visibility,published_at=EXCLUDED.published_at,author=EXCLUDED.author,updated_at=EXCLUDED.updated_at,parent_id=EXCLUDED.parent_id,menu_order=EXCLUDED.menu_order,template_key=EXCLUDED.template_key,excerpt=EXCLUDED.excerpt,featured_media=EXCLUDED.featured_media,comment_status=EXCLUDED.comment_status,ping_status=EXCLUDED.ping_status,sticky=EXCLUDED.sticky,format=EXCLUDED.format,deleted_at=EXCLUDED.deleted_at,last_edited_by=EXCLUDED.last_edited_by,type_definition_revision=EXCLUDED.type_definition_revision,status_definition_revision=EXCLUDED.status_definition_revision,host_session_id=EXCLUDED.host_session_id WHERE content_entries.type IN (${sqlList(session.scope.typeKeys)}) RETURNING id`)
  if(written.length!==1)fail('conflict','an entry of this import belongs to a content type outside its scope',`entry:${id}`)
  await tx.execute(sql`DELETE FROM content_entry_terms WHERE entry_id=${id}`)
  for(const termId of termIds)await tx.execute(sql`INSERT INTO content_entry_terms (entry_id,term_id) VALUES (${id},${termId}) ON CONFLICT (entry_id,term_id) DO NOTHING`)
  return true
}
async function applyRevisionMutation(tx:ContentTransaction,session:ContentImportSession,mutation:ParsedMutation):Promise<boolean>{
  if(mutation.kind!=='revision')return false
  if(mutation.action==='preserve')return true
  const after=mutationAfter(mutation.record),id=uuid(after.id,'revision.id'),entryId=uuid(after.entryId,'revision.entryId'),title=typeof after.title==='string'?after.title:fail('integrity','staged revision title is invalid'),body=typeof after.body==='string'?after.body:fail('integrity','staged revision body is invalid'),slug=boundedString(after.slug,'revision.slug',256),type=key(after.type,'revision.type'),termIds=array(after.termIds,'revision.termIds',10000).map((value,index)=>uuid(value,`revision.termIds.${index}`)),snapshot=after.snapshot===undefined?null:nullableJson(after.snapshot),editor=boundedString(after.editor,'revision.editor',512),createdAt=iso(after.createdAt,'revision.createdAt')
  const exists=(await execRows<{id:string}>(tx,sql`SELECT id FROM content_revisions WHERE id=${id}`))[0]!==undefined
  if(exists)await tx.execute(sql`UPDATE content_revisions SET entry_id=${entryId},title=${title},body=${body},slug=${slug},type=${type},term_ids=${JSON.stringify(termIds)},snapshot=${snapshot},editor=${editor},created_at=${createdAt},host_session_id=${session.staging.hostSessionId} WHERE id=${id}`)
  else await tx.execute(sql`INSERT INTO content_revisions (id,entry_id,title,body,slug,type,term_ids,snapshot,editor,created_at,host_session_id) VALUES (${id},${entryId},${title},${body},${slug},${type},${JSON.stringify(termIds)},${snapshot},${editor},${createdAt},${session.staging.hostSessionId})`)
  return true
}
async function applyStagedMutation(tx:ContentTransaction,session:ContentImportSession,value:ContentSchemaValue):Promise<void>{const mutation=parseMutation(value);if(await applyDefinitionMutation(tx,session,mutation))return;if(await applyTermMutation(tx,session,mutation))return;if(await applyEntryMutation(tx,session,mutation))return;if(await applyRevisionMutation(tx,session,mutation))return;fail('integrity','unknown staged mutation')}

async function restoreDefinitionMutation(tx:ContentTransaction,session:ContentImportSession,mutation:ParsedMutation):Promise<boolean>{
  if(mutation.kind!=='type'&&mutation.kind!=='status')return false
  const after=mutationAfter(mutation.record),keyValue=boundedString(after.key,'definition.key',128),beforeBundle=plain(mutation.record.before,'definition.before'),beforeCurrent=beforeBundle.current
  await tx.execute(sql`DELETE FROM content_definition_versions WHERE definition_kind=${mutation.kind} AND definition_key=${keyValue} AND host_session_id=${session.staging.hostSessionId}`)
  if(mutation.action==='preserve')return true
  if(beforeCurrent===null){
    if(mutation.kind==='type')await tx.execute(sql`DELETE FROM content_type_definitions WHERE key=${keyValue} AND host_session_id=${session.staging.hostSessionId}`)
    else await tx.execute(sql`DELETE FROM content_status_definitions WHERE key=${keyValue} AND host_session_id=${session.staging.hostSessionId}`)
    return true
  }
  const before=plain(beforeCurrent,'definition.before.current'),origin=boundedString(before.origin,'definition.before.origin',16),version=positive(Number(before.version),'definition.before.version'),active=boolValue(before.active),revision=positive(Number(before.currentRevision),'definition.before.currentRevision'),hash=boundedString(before.canonicalHash,'definition.before.canonicalHash',128),definition=plain(before.definition,'definition.before.definition'),shadow=before.shadowedDbVersion===null||before.shadowedDbVersion===undefined?null:positive(Number(before.shadowedDbVersion),'definition.before.shadowedDbVersion'),host=before.hostSessionId===null||before.hostSessionId===undefined?null:String(before.hostSessionId),createdAt=corpusDate(before.createdAt,'definition.before.createdAt'),updatedAt=corpusDate(before.updatedAt,'definition.before.updatedAt')
  if(origin!=='code'&&origin!=='db'&&origin!=='import')fail('integrity','definition before-image origin is invalid')
  if(mutation.kind==='type')await tx.execute(sql`INSERT INTO content_type_definitions (key,origin,version,active,current_revision,canonical_hash,definition,shadowed_db_version,host_session_id,created_at,updated_at) VALUES (${keyValue},${origin},${version},${active},${revision},${hash},${JSON.stringify(definition)},${shadow},${host},${createdAt},${updatedAt}) ON CONFLICT (key) DO UPDATE SET origin=EXCLUDED.origin,version=EXCLUDED.version,active=EXCLUDED.active,current_revision=EXCLUDED.current_revision,canonical_hash=EXCLUDED.canonical_hash,definition=EXCLUDED.definition,shadowed_db_version=EXCLUDED.shadowed_db_version,host_session_id=EXCLUDED.host_session_id,created_at=EXCLUDED.created_at,updated_at=EXCLUDED.updated_at`)
  else await tx.execute(sql`INSERT INTO content_status_definitions (key,origin,version,active,current_revision,canonical_hash,definition,shadowed_db_version,host_session_id,created_at,updated_at) VALUES (${keyValue},${origin},${version},${active},${revision},${hash},${JSON.stringify(definition)},${shadow},${host},${createdAt},${updatedAt}) ON CONFLICT (key) DO UPDATE SET origin=EXCLUDED.origin,version=EXCLUDED.version,active=EXCLUDED.active,current_revision=EXCLUDED.current_revision,canonical_hash=EXCLUDED.canonical_hash,definition=EXCLUDED.definition,shadowed_db_version=EXCLUDED.shadowed_db_version,host_session_id=EXCLUDED.host_session_id,created_at=EXCLUDED.created_at,updated_at=EXCLUDED.updated_at`)
  return true
}
async function restoreTermMutation(tx:ContentTransaction,session:ContentImportSession,mutation:ParsedMutation):Promise<boolean>{
  if(mutation.kind==='taxonomy')return true
  if(mutation.kind!=='term')return false
  if(mutation.action==='preserve')return true
  const destId=uuid(mutation.record.destId,'term.destId'),before=mutationBefore(mutation.record)
  if(before===null){await tx.execute(sql`DELETE FROM content_terms WHERE id=${destId} AND host_session_id=${session.staging.hostSessionId}`);return true}
  const row=plain(before,'term.before'),taxonomy=key(row.taxonomy,'term.before.taxonomy'),slug=boundedString(row.slug,'term.before.slug',256),name=boundedString(row.name,'term.before.name',512),parentId=row.parentId===null?null:uuid(row.parentId,'term.before.parentId'),depth=nonnegative(Number(row.depth),'term.before.depth'),createdAt=corpusDate(row.createdAt,'term.before.createdAt'),host=row.hostSessionId===null||row.hostSessionId===undefined?null:String(row.hostSessionId)
  await tx.execute(sql`INSERT INTO content_terms (id,taxonomy,slug,name,parent_id,depth,created_at,host_session_id) VALUES (${destId},${taxonomy},${slug},${name},${parentId},${depth},${createdAt},${host}) ON CONFLICT (id) DO UPDATE SET taxonomy=EXCLUDED.taxonomy,slug=EXCLUDED.slug,name=EXCLUDED.name,parent_id=EXCLUDED.parent_id,depth=EXCLUDED.depth,created_at=EXCLUDED.created_at,host_session_id=EXCLUDED.host_session_id`)
  return true
}

async function restoreEntryMutation(tx:ContentTransaction,session:ContentImportSession,mutation:ParsedMutation):Promise<boolean>{
  if(mutation.kind!=='entry')return false
  if(mutation.action==='preserve')return true
  const destId=uuid(mutation.record.destId,'entry.destId'),before=mutationBefore(mutation.record)
  if(before===null){await tx.execute(sql`DELETE FROM content_entries WHERE id=${destId} AND host_session_id=${session.staging.hostSessionId}`);return true}
  const row=plain(before,'entry.before'),slug=boundedString(row.slug,'entry.before.slug',256),type=key(row.type,'entry.before.type'),title=typeof row.title==='string'?row.title:fail('integrity','entry before title is invalid'),body=typeof row.body==='string'?row.body:fail('integrity','entry before body is invalid'),status=key(row.status,'entry.before.status'),visibility=row.visibility,publishedAt=row.publishedAt===null?null:corpusDate(row.publishedAt,'entry.before.publishedAt'),author=boundedString(row.author,'entry.before.author',512),createdAt=corpusDate(row.createdAt,'entry.before.createdAt'),updatedAt=corpusDate(row.updatedAt,'entry.before.updatedAt'),parentId=row.parentId===null?null:uuid(row.parentId,'entry.before.parentId'),menuOrder=nonnegative(Number(row.menuOrder),'entry.before.menuOrder'),templateKey=row.templateKey===null?null:boundedString(row.templateKey,'entry.before.templateKey',256),excerpt=typeof row.excerpt==='string'?row.excerpt:fail('integrity','entry before excerpt is invalid'),commentStatus=row.commentStatus,pingStatus=row.pingStatus,sticky=boolValue(row.sticky),format=row.format===null?null:boundedString(row.format,'entry.before.format',128),deletedAt=row.deletedAt===null?null:corpusDate(row.deletedAt,'entry.before.deletedAt'),lastEditedBy=boundedString(row.lastEditedBy,'entry.before.lastEditedBy',512),typeRevision=positive(Number(row.typeDefinitionRevision),'entry.before.typeDefinitionRevision'),statusRevision=positive(Number(row.statusDefinitionRevision),'entry.before.statusDefinitionRevision'),host=row.hostSessionId===null||row.hostSessionId===undefined?null:String(row.hostSessionId),featuredMedia=nullableJson(row.featuredMedia),beforeTerms=array(mutation.record.beforeTermIds??[],'entry.beforeTermIds',10000).map((value,index)=>uuid(value,`entry.beforeTermIds.${index}`))
  if(visibility!=='public'&&visibility!=='private'&&visibility!=='members')fail('integrity','entry before visibility is invalid');if(commentStatus!=='open'&&commentStatus!=='closed')fail('integrity','entry before comment status is invalid');if(pingStatus!=='open'&&pingStatus!=='closed')fail('integrity','entry before ping status is invalid')
  await tx.execute(sql`INSERT INTO content_entries (id,slug,type,title,body,status,visibility,published_at,author,created_at,updated_at,parent_id,menu_order,template_key,excerpt,featured_media,comment_status,ping_status,sticky,format,deleted_at,last_edited_by,type_definition_revision,status_definition_revision,host_session_id) VALUES (${destId},${slug},${type},${title},${body},${status},${visibility},${publishedAt},${author},${createdAt},${updatedAt},${parentId},${menuOrder},${templateKey},${excerpt},${featuredMedia},${commentStatus},${pingStatus},${sticky},${format},${deletedAt},${lastEditedBy},${typeRevision},${statusRevision},${host}) ON CONFLICT (id) DO UPDATE SET slug=EXCLUDED.slug,type=EXCLUDED.type,title=EXCLUDED.title,body=EXCLUDED.body,status=EXCLUDED.status,visibility=EXCLUDED.visibility,published_at=EXCLUDED.published_at,author=EXCLUDED.author,created_at=EXCLUDED.created_at,updated_at=EXCLUDED.updated_at,parent_id=EXCLUDED.parent_id,menu_order=EXCLUDED.menu_order,template_key=EXCLUDED.template_key,excerpt=EXCLUDED.excerpt,featured_media=EXCLUDED.featured_media,comment_status=EXCLUDED.comment_status,ping_status=EXCLUDED.ping_status,sticky=EXCLUDED.sticky,format=EXCLUDED.format,deleted_at=EXCLUDED.deleted_at,last_edited_by=EXCLUDED.last_edited_by,type_definition_revision=EXCLUDED.type_definition_revision,status_definition_revision=EXCLUDED.status_definition_revision,host_session_id=EXCLUDED.host_session_id`)
  await tx.execute(sql`DELETE FROM content_entry_terms WHERE entry_id=${destId}`);for(const termId of beforeTerms)await tx.execute(sql`INSERT INTO content_entry_terms (entry_id,term_id) VALUES (${destId},${termId}) ON CONFLICT (entry_id,term_id) DO NOTHING`)
  return true
}
async function restoreRevisionMutation(tx:ContentTransaction,session:ContentImportSession,mutation:ParsedMutation):Promise<boolean>{
  if(mutation.kind!=='revision')return false
  if(mutation.action==='preserve')return true
  const destId=uuid(mutation.record.destId,'revision.destId'),before=mutationBefore(mutation.record)
  if(before===null){await tx.execute(sql`DELETE FROM content_revisions WHERE id=${destId} AND host_session_id=${session.staging.hostSessionId}`);return true}
  const row=plain(before,'revision.before'),entryId=uuid(row.entryId,'revision.before.entryId'),title=typeof row.title==='string'?row.title:fail('integrity','revision before title is invalid'),body=typeof row.body==='string'?row.body:fail('integrity','revision before body is invalid'),slug=boundedString(row.slug,'revision.before.slug',256),type=key(row.type,'revision.before.type'),termIds=array(row.termIds,'revision.before.termIds',10000).map((value,index)=>uuid(value,`revision.before.termIds.${index}`)),snapshot=row.snapshot===null||row.snapshot===undefined?null:nullableJson(row.snapshot),editor=boundedString(row.editor,'revision.before.editor',512),createdAt=corpusDate(row.createdAt,'revision.before.createdAt'),host=row.hostSessionId===null||row.hostSessionId===undefined?null:String(row.hostSessionId)
  const updated=await execRows<{id:string}>(tx,sql`UPDATE content_revisions SET entry_id=${entryId},title=${title},body=${body},slug=${slug},type=${type},term_ids=${JSON.stringify(termIds)},snapshot=${snapshot},editor=${editor},created_at=${createdAt},host_session_id=${host} WHERE id=${destId} RETURNING id`);if(updated.length!==1)fail('integrity','revision before-image target disappeared')
  return true
}
async function restoreStagedMutation(tx:ContentTransaction,session:ContentImportSession,value:ContentSchemaValue):Promise<void>{const mutation=parseMutation(value);if(await restoreRevisionMutation(tx,session,mutation))return;if(await restoreEntryMutation(tx,session,mutation))return;if(await restoreTermMutation(tx,session,mutation))return;if(await restoreDefinitionMutation(tx,session,mutation))return;fail('integrity','unknown staged mutation')}

async function readValidatedLedger(tx:ContentTransaction,journal:ContentImportJournal,session:ContentImportSession):Promise<readonly {batch:number;staged:StagedBatch}[]>{const reverse=await journal.readBatchesReverse(tx,session.id,session.planHash,session.manifestHash);if(reverse.length!==session.appliedBatches)fail('integrity','import batch ledger count differs from session');const forward=[...reverse].reverse().map((item)=>({batch:item.batch,staged:stagedBatchFromValue(item.beforeImage)}));for(let i=0;i<forward.length;i++)if(forward[i]!.batch!==i)fail('integrity','import batch ledger sequence is invalid');let lastSection=-1,lastEnd=0;for(const item of forward){const sectionIndex=(['type','status','taxonomy','term','entry','revision'] as const).indexOf(item.staged.section);if(sectionIndex<lastSection)fail('integrity','import batch section order is invalid');if(sectionIndex===lastSection&&item.staged.offset!==lastEnd)fail('integrity','import batch offset sequence is invalid');if(sectionIndex>lastSection){lastSection=sectionIndex;lastEnd=0;if(item.staged.offset!==0)fail('integrity','import section does not start at offset zero')}lastEnd=item.staged.offset+item.staged.mutations.length}return Object.freeze(forward)}

function replaceCorpusRow(rows:readonly ContentSchemaValue[],identity:(row:Record<string,unknown>)=>string,id:string,next:ContentSchemaValue|null):readonly ContentSchemaValue[]{const result=rows.filter((row)=>identity(plain(row,'corpus.row'))!==id);if(next!==null)result.push(next);return Object.freeze(result.sort((a,b)=>identity(plain(a,'corpus.row')).localeCompare(identity(plain(b,'corpus.row')))))}
function projectTermsToTaxonomies(terms:readonly ContentSchemaValue[],taxonomyKeys:readonly string[]):readonly ContentSchemaValue[]{const visible=new Set(taxonomyKeys);return Object.freeze(terms.filter((value)=>visible.has(String(plain(value,'corpus.term').taxonomy))))}
function predictPostPublishSnapshot(snapshot:ContentDestinationCorpusSnapshot,ledger:readonly {batch:number;staged:StagedBatch}[],session:ContentImportSession):ContentDestinationCorpusSnapshot{
  let types=snapshot.types,statuses=snapshot.statuses,versions=snapshot.versions,terms=snapshot.terms,entries=snapshot.entries,assignments=snapshot.assignments,revisions=snapshot.revisions
  for(const {staged} of ledger)for(const raw of staged.mutations){const mutation=parseMutation(raw);if(mutation.action==='preserve'||mutation.action==='noop')continue
    if(mutation.kind==='type'||mutation.kind==='status'){
      const after=mutationAfter(mutation.record),definitionKey=String(after.key),currentRows=mutation.kind==='type'?types:statuses,current=currentRows.find((row)=>String(plain(row,'definition').key)===definitionKey),currentRecord=current?plain(current,'definition'):null
      for(const rawVersion of array(after.versions,'definition.versions',1000)){const version=plain(rawVersion,'definition.version'),identity=`${mutation.kind}:${definitionKey}:${Number(version.revision)}`;if(!versions.some((row)=>{const value=plain(row,'definitionVersion');return `${value.kind}:${value.key}:${Number(value.revision)}`===identity}))versions=replaceCorpusRow(versions,(row)=>`${row.kind}:${row.key}:${Number(row.revision)}`,identity,schemaValue({kind:mutation.kind,key:definitionKey,revision:Number(version.revision),canonicalHash:String(version.canonicalHash),definition:version.definition,origin:'import',createdAt:String(version.createdAt)}))}
      let next:ContentSchemaValue
      if(mutation.action==='shadow'){if(currentRecord===null)fail('integrity','shadow mutation has no destination definition');next=schemaValue({...currentRecord,shadowedDbVersion:Number(after.version)})}
      else next=schemaValue({key:definitionKey,origin:'import',version:Number(after.version),active:boolValue(after.active),currentRevision:Number(after.revision),canonicalHash:String(after.canonicalHash),definition:after.definition,shadowedDbVersion:null})
      if(mutation.kind==='type')types=replaceCorpusRow(types,(row)=>String(row.key),definitionKey,next);else statuses=replaceCorpusRow(statuses,(row)=>String(row.key),definitionKey,next);continue
    }
    if(mutation.kind==='term'){const after=mutationAfter(mutation.record),id=String(after.id);terms=replaceCorpusRow(terms,(row)=>String(row.id),id,schemaValue({...after,hostSessionId:session.staging.hostSessionId}));continue}
    if(mutation.kind==='entry'){const after=mutationAfter(mutation.record),id=String(after.id),termIds=array(after.termIds,'entry.termIds',10000).map(String);entries=replaceCorpusRow(entries,(row)=>String(row.id),id,schemaValue({...after,hostSessionId:session.staging.hostSessionId,termIds:undefined}));assignments=assignments.filter((row)=>String(plain(row,'assignment').entryId)!==id);assignments=Object.freeze([...assignments,...termIds.map((termId)=>schemaValue({entryId:id,termId}))].sort((a,b)=>{const left=plain(a,'assignment'),right=plain(b,'assignment');return `${left.entryId}:${left.termId}`.localeCompare(`${right.entryId}:${right.termId}`)}));continue}
    if(mutation.kind==='revision'){const after=mutationAfter(mutation.record),id=String(after.id);revisions=replaceCorpusRow(revisions,(row)=>String(row.id),id,schemaValue({id,entryId:after.entryId,title:after.title,body:after.body,slug:after.slug,type:after.type,termIds:after.termIds,snapshot:after.snapshot??null,editor:after.editor,createdAt:after.createdAt,hostSessionId:session.staging.hostSessionId}))}
  }
  const statusKeys=Object.freeze(statuses.map((row)=>String(plain(row,'status').key)).sort()),taxonomyKeys=Object.freeze([...new Set(types.flatMap((row)=>{try{return normalizeContentTypeDefinition(plain(row,'type').definition as ContentTypeDefinition).taxonomies}catch{return []}}))].sort())
  terms=projectTermsToTaxonomies(terms,taxonomyKeys)
  return Object.freeze({...snapshot,statusKeys,taxonomyKeys,types,statuses,versions,terms,entries,assignments,revisions})
}

function d1Ledger(row:JournalRow,session:ContentImportSession):readonly {batch:number;staged:StagedBatch}[]{
  const payload=rowJson(row.payload),batches=Array.isArray(payload.batches)?payload.batches as {batch:number;beforeImage:ContentSchemaValue}[]:[]
  if(batches.length!==session.appliedBatches)fail('integrity','import batch ledger count differs from session')
  const ledger=batches.map((item,index)=>{if(item.batch!==index)fail('integrity','import batch ledger sequence is invalid');return {batch:item.batch,staged:stagedBatchFromValue(item.beforeImage)}})
  let section=-1,end=0;for(const item of ledger){const next=(['type','status','taxonomy','term','entry','revision'] as const).indexOf(item.staged.section);if(next<section||(next===section&&item.staged.offset!==end)||(next>section&&item.staged.offset!==0))fail('integrity','import batch ledger is not contiguous');section=next;end=item.staged.offset+item.staged.mutations.length}return Object.freeze(ledger)
}
async function readRetainedLedger(db:Pick<D1Client<ContentSchema>,'execute'>,session:ContentImportSession):Promise<readonly {batch:number;staged:StagedBatch}[]>{
  const row=(await execRows<JournalRow>(db,sql`SELECT import_id AS "importId",host_session_id AS "hostSessionId",manifest_hash AS "manifestHash",plan_hash AS "planHash",state,version,next_section AS "nextSection",next_offset AS "nextOffset",high_water_mark AS "highWaterMark",payload FROM content_import_journal WHERE import_id=${session.id} AND host_session_id=${session.staging.hostSessionId} AND plan_hash=${session.planHash} AND manifest_hash=${session.manifestHash}`))[0]
  if(!row)fail('authorization','import session is unavailable')
  const retained=sessionFromRow(row!)
  if(retained.journalVersion!==session.journalVersion||retained.state!==session.state||retained.nextSection!==session.nextSection||retained.nextOffset!==session.nextOffset||retained.appliedBatches!==session.appliedBatches)fail('stale-journal','journal coordinate changed')
  return d1Ledger(row!,session)
}

/** Predict the exact semantic corpus hash produced by publishing a retained staged ledger. */
async function predictPublishedContentImportCorpus(
  db:Pick<D1Client<ContentSchema>,'execute'>,
  session:ContentImportSession,
):Promise<string>{
  const ledger=await readRetainedLedger(db,session),extraTaxonomyKeys=ledger.flatMap(({staged})=>staged.mutations.flatMap((raw)=>{const mutation=parseMutation(raw);if(mutation.kind!=='type')return [];try{return normalizeContentTypeDefinition(mutationAfter(mutation.record).definition as ContentTypeDefinition).taxonomies}catch{return []}})),snapshot=await readDestinationCorpus(db,session.scope,extraTaxonomyKeys)
  return hashDestinationCorpus(predictPostPublishSnapshot(snapshot,ledger,session))
}
function affectedCounts(ledger:readonly {batch:number;staged:StagedBatch}[]):Readonly<Record<string,number>>{const counts:Record<string,number>={};for(const {staged} of ledger)for(const raw of staged.mutations){const mutation=parseMutation(raw);if(mutation.action==='preserve'||mutation.action==='noop')continue;counts[mutation.kind]=(counts[mutation.kind]??0)+1}return Object.freeze(counts)}
async function beforeImageHash(ledger:readonly {batch:number;staged:StagedBatch}[]):Promise<string>{return canonicalContentMigrationHash(schemaValue(ledger.map((item)=>({batch:item.batch,staged:item.staged}))))}
function lifecycleEvent(kind:ContentImportLifecycleEvent['kind'],operationId:string,session:ContentImportSession,actor:Actor,counts:Readonly<Record<string,number>>):ContentImportLifecycleEvent{return Object.freeze({id:crypto.randomUUID(),version:1,kind,operationId,sessionId:session.id,planHash:session.planHash,manifestHash:session.manifestHash,userId: actor.userId,scope:session.scope,authorizationPolicyVersion:session.authorizationPolicyVersion,affectedCounts:counts})}

function addChecked(items:D1BatchItem[],db:ContentImportD1PreparationDb,query:SQLWrapper,expected=1):void{items.push(db.prepare(query),db.prepare(d1AssertPreviousChanges(expected)))}
function assertD1StatementBudget(operation:'start'|'resume'|'publish'|'reversePublished',count:number):void{if(!Number.isSafeInteger(count)||count<1||count>CONTENT_IMPORT_D1_STATEMENT_BUDGET)fail('limit',`${operation} contribution requires ${count} D1 statements; maximum is ${CONTENT_IMPORT_D1_STATEMENT_BUDGET}`,'d1Statements')}
function exactCorpusGuardCount(snapshot:ContentDestinationCorpusSnapshot):number{return 1+snapshot.types.length+snapshot.statuses.length+snapshot.versions.length+snapshot.terms.length+snapshot.entries.length+snapshot.assignments.length+snapshot.revisions.length}
function insertedDefinitionVersions(mutation:ParsedMutation):readonly unknown[]{const before=plain(mutation.record.before,'definition.before'),retained=new Set(array(before.versions,'definition.before.versions',1000).map((value)=>Number(plain(value,'definition.before.version').revision)));return Object.freeze(array(mutationAfter(mutation.record).versions,'definition.versions',1000).filter((value)=>!retained.has(Number(plain(value,'definition.version').revision))))}
function publicationGuardCoversReplacement(
  mutation: ParsedMutation,
  snapshot: ContentDestinationCorpusSnapshot,
): boolean {
  if (mutation.action !== 'replace') return false
  if (mutation.kind === 'term') return snapshot.taxonomyKeys.includes(String(mutationAfter(mutation.record).taxonomy))
  if (mutation.kind === 'entry') return snapshot.mappedTypeKeys.includes(String(mutationAfter(mutation.record).type))
  return false
}
function publishMutationStatementCount(raw: ContentSchemaValue, snapshot: ContentDestinationCorpusSnapshot): number {
  const mutation = parseMutation(raw)
  if (mutation.action === 'preserve' || mutation.action === 'noop') return 0
  const covered = publicationGuardCoversReplacement(mutation, snapshot)
  const writeCount = mutation.action === 'create' || covered ? 1 : 2
  if (mutation.kind === 'type' || mutation.kind === 'status') return insertedDefinitionVersions(mutation).length + writeCount
  if (mutation.kind === 'term' || mutation.kind === 'revision') return writeCount
  const assignmentCount = array(mutationAfter(mutation.record).termIds, 'entry.termIds', 10000).length
  return writeCount + (covered ? 1 : 2) + assignmentCount
}
function reverseMutationStatementCount(raw:ContentSchemaValue):number{const mutation=parseMutation(raw);if(mutation.action==='preserve'||mutation.action==='noop')return 0;if(mutation.kind==='entry'){const before=mutationBefore(mutation.record);return 2+2+array(mutation.record.beforeTermIds??[],'entry.beforeTermIds',10000).length}if(mutation.kind==='type'||mutation.kind==='status')return 4;return 2}
function preparePublishMutation(items:D1BatchItem[],db:ContentImportD1PreparationDb,session:ContentImportSession,raw:ContentSchemaValue,now:string,phase:'versions'|'canonical',predictedSnapshot:ContentDestinationCorpusSnapshot):void{
  const mutation=parseMutation(raw);if(mutation.action==='preserve'||mutation.action==='noop')return;const after=mutationAfter(mutation.record),host=session.staging.hostSessionId
  if(mutation.kind==='type'||mutation.kind==='status'){
    const definitionKey=key(after.key,'definition.key')
    if(phase==='versions'){for(const value of insertedDefinitionVersions(mutation)){const version=plain(value,'definition.version');items.push(db.prepare(sql`INSERT INTO content_definition_versions (definition_kind,definition_key,revision,canonical_hash,definition,origin,host_session_id,created_at) VALUES (${mutation.kind},${definitionKey},${positive(Number(version.revision),'definition.version.revision')},${boundedString(version.canonicalHash,'definition.version.canonicalHash',128)},${JSON.stringify(plain(version.definition,'definition.version.definition'))},'import',${host},${iso(version.createdAt,'definition.version.createdAt')})`))}return}
    const version=positive(Number(after.version),'definition.version'),revision=positive(Number(after.revision),'definition.revision'),hash=boundedString(after.canonicalHash,'definition.canonicalHash',128),definition=JSON.stringify(plain(after.definition,'definition.definition')),active=boolValue(after.active)
    if(mutation.action==='shadow'){addChecked(items,db,mutation.kind==='type'?sql`UPDATE content_type_definitions SET shadowed_db_version=${version},updated_at=${now} WHERE key=${definitionKey} AND origin='code'`:sql`UPDATE content_status_definitions SET shadowed_db_version=${version},updated_at=${now} WHERE key=${definitionKey} AND origin='code'`);return}
    if(mutation.action==='create'){items.push(db.prepare(mutation.kind==='type'?sql`INSERT INTO content_type_definitions (key,origin,version,active,current_revision,canonical_hash,definition,shadowed_db_version,host_session_id,created_at,updated_at) VALUES (${definitionKey},'import',${version},${active},${revision},${hash},${definition},NULL,${host},${now},${now})`:sql`INSERT INTO content_status_definitions (key,origin,version,active,current_revision,canonical_hash,definition,shadowed_db_version,host_session_id,created_at,updated_at) VALUES (${definitionKey},'import',${version},${active},${revision},${hash},${definition},NULL,${host},${now},${now})`));return}
    const before=plain(plain(mutation.record.before,'definition.before').current,'definition.before.current'),where=sql`key=${definitionKey} AND origin=${String(before.origin)} AND version=${Number(before.version)} AND current_revision=${Number(before.currentRevision)} AND canonical_hash=${String(before.canonicalHash)}`
    addChecked(items,db,mutation.kind==='type'?sql`UPDATE content_type_definitions SET origin='import',version=${version},active=${active},current_revision=${revision},canonical_hash=${hash},definition=${definition},shadowed_db_version=NULL,host_session_id=${host},updated_at=${now} WHERE ${where}`:sql`UPDATE content_status_definitions SET origin='import',version=${version},active=${active},current_revision=${revision},canonical_hash=${hash},definition=${definition},shadowed_db_version=NULL,host_session_id=${host},updated_at=${now} WHERE ${where}`);return
  }
  if(phase==='versions')return
  const covered = publicationGuardCoversReplacement(mutation, predictedSnapshot)
  if(mutation.kind==='term'){
    const id=uuid(after.id,'term.id'),taxonomy=key(after.taxonomy,'term.taxonomy'),slug=boundedString(after.slug,'term.slug',256),name=boundedString(after.name,'term.name',512),parent=after.parentId===null?null:uuid(after.parentId,'term.parentId'),depth=nonnegative(Number(after.depth),'term.depth'),created=iso(after.createdAt,'term.createdAt')
    if(mutation.action==='create')items.push(db.prepare(sql`INSERT INTO content_terms (id,taxonomy,slug,name,parent_id,depth,created_at,host_session_id) VALUES (${id},${taxonomy},${slug},${name},${parent},${depth},${created},${host})`))
    else {
      const update = sql`UPDATE content_terms SET slug=${slug},name=${name},parent_id=${parent},depth=${depth},host_session_id=${host} WHERE id=${id} AND taxonomy=${taxonomy}`
      if (covered) items.push(db.prepare(update))
      else addChecked(items, db, update)
    }
    return
  }
  if(mutation.kind==='entry'){
    const id=uuid(after.id,'entry.id'),terms=array(after.termIds,'entry.termIds',10000).map((value,index)=>uuid(value,`entry.termIds.${index}`)),values=sql`${id},${String(after.slug)},${String(after.type)},${String(after.title)},${String(after.body)},${String(after.status)},${String(after.visibility)},${after.publishedAt===null?null:String(after.publishedAt)},${String(after.author)},${String(after.createdAt)},${String(after.updatedAt)},${after.parentId===null?null:String(after.parentId)},${Number(after.menuOrder)},${after.templateKey===null?null:String(after.templateKey)},${String(after.excerpt)},${nullableJson(after.featuredMedia)},${String(after.commentStatus)},${String(after.pingStatus)},${boolValue(after.sticky)},${after.format===null?null:String(after.format)},${after.deletedAt===null?null:String(after.deletedAt)},${String(after.lastEditedBy)},${Number(after.typeDefinitionRevision)},${Number(after.statusDefinitionRevision)},${host}`
    if(mutation.action==='create')items.push(db.prepare(sql`INSERT INTO content_entries (id,slug,type,title,body,status,visibility,published_at,author,created_at,updated_at,parent_id,menu_order,template_key,excerpt,featured_media,comment_status,ping_status,sticky,format,deleted_at,last_edited_by,type_definition_revision,status_definition_revision,host_session_id) VALUES (${values})`))
    else {
      const update = sql`UPDATE content_entries SET slug=${String(after.slug)},type=${String(after.type)},title=${String(after.title)},body=${String(after.body)},status=${String(after.status)},visibility=${String(after.visibility)},published_at=${after.publishedAt===null?null:String(after.publishedAt)},author=${String(after.author)},updated_at=${String(after.updatedAt)},parent_id=${after.parentId===null?null:String(after.parentId)},menu_order=${Number(after.menuOrder)},template_key=${after.templateKey===null?null:String(after.templateKey)},excerpt=${String(after.excerpt)},featured_media=${nullableJson(after.featuredMedia)},comment_status=${String(after.commentStatus)},ping_status=${String(after.pingStatus)},sticky=${boolValue(after.sticky)},format=${after.format===null?null:String(after.format)},deleted_at=${after.deletedAt===null?null:String(after.deletedAt)},last_edited_by=${String(after.lastEditedBy)},type_definition_revision=${Number(after.typeDefinitionRevision)},status_definition_revision=${Number(after.statusDefinitionRevision)},host_session_id=${host} WHERE id=${id} AND type IN (SELECT value FROM json_each(${JSON.stringify(session.scope.typeKeys)}))`
      if (covered) items.push(db.prepare(update))
      else addChecked(items, db, update)
    }
    const deleteAssignments = sql`DELETE FROM content_entry_terms WHERE entry_id=${id}`
    const previousAssignmentCount = array(mutation.record.beforeTermIds ?? [], 'entry.beforeTermIds', 10000).length
    if (covered) items.push(db.prepare(deleteAssignments))
    else addChecked(items, db, deleteAssignments, previousAssignmentCount)
    for (const term of terms) items.push(db.prepare(sql`INSERT INTO content_entry_terms (entry_id,term_id) VALUES (${id},${term})`))
    return
  }
  const id=uuid(after.id,'revision.id'),entryId=uuid(after.entryId,'revision.entryId'),termIds=JSON.stringify(array(after.termIds,'revision.termIds',10000)),snapshot=after.snapshot===undefined?null:nullableJson(after.snapshot)
  if(mutation.action==='create')items.push(db.prepare(sql`INSERT INTO content_revisions (id,entry_id,title,body,slug,type,term_ids,snapshot,editor,created_at,host_session_id) VALUES (${id},${entryId},${String(after.title)},${String(after.body)},${String(after.slug)},${String(after.type)},${termIds},${snapshot},${String(after.editor)},${String(after.createdAt)},${host})`));else addChecked(items,db,sql`UPDATE content_revisions SET entry_id=${entryId},title=${String(after.title)},body=${String(after.body)},slug=${String(after.slug)},type=${String(after.type)},term_ids=${termIds},snapshot=${snapshot},editor=${String(after.editor)},created_at=${String(after.createdAt)},host_session_id=${host} WHERE id=${id}`)
}

/** The statuses that get another version. Reversing an import also takes away the ones that it created. */
function statusesChangedBy(kindOf:'publish'|'reversePublished',ledger:readonly {staged:StagedBatch}[]):readonly string[]{
  return ledger.flatMap(({staged})=>staged.mutations.map(parseMutation)).filter(({kind,action,record})=>kind==='status'&&(action==='replace'
    ?plain(plain(record.before,'status.before').current,'status.before.current').canonicalHash!==mutationAfter(record).canonicalHash:action==='create'&&kindOf==='reversePublished')).map(({record})=>String(mutationAfter(record).key))
}
/** An entry outside the import that has such a status would stay behind on another version, and nobody would see it. */
async function assertNoneLeftBehind(tx:ContentImportReadDb,changed:readonly string[],scope:ContentImportScope):Promise<void>{
  const used=await execRowsForList<{type:string}>(tx,changed,(list)=>sql`SELECT DISTINCT type FROM content_entries WHERE status IN (${list})`)
  if(used.some(({type})=>!scope.typeKeys.includes(type)))fail('conflict','entries that are not part of this import have a status that it changes','status')
}
/** The same for the batch of D1. */
function d1NoneLeftBehind(changed:readonly string[],scope:ContentImportScope):SQL{
  return changed.length===0?sql.empty():sql`AND NOT EXISTS (SELECT 1 FROM content_entries WHERE status IN (SELECT value FROM json_each(${JSON.stringify(changed)}))
    AND type NOT IN (SELECT value FROM json_each(${JSON.stringify(scope.typeKeys)})))`
}

export async function preparePublishContentImportD1(db:ContentImportD1PreparationDb,actor:Actor,authorization:ContentImportAuthorization,sessionIdInput:string,command:ContentImportCommand):Promise<ContentImportD1TerminalContribution>{
  assertD1Scope(command.scope)
  const sessionId=boundedString(sessionIdInput,'sessionId',128),operationId=boundedString(command.operationId,'operationId',256),authInput=authorizationInputFromCommand(command),policy=await assertImportAuthorized(db,actor,authorization,'publish',authInput)
  if(policy!==command.expectedAuthorizationPolicyVersion)fail('authorization','import scope is unavailable');const commandHash=await canonicalCommandHash('publish',sessionId,actor,command),scope=principalScope(actor)
  const {journal,receiptEvidence}=await readPublishEvidence(db,sessionId,operationId),receipt=receiptEvidence?.receipt
  if(receipt&&receiptEvidence){if(receipt.kind!=='publish'||receipt.commandHash!==commandHash||receipt.principalScope!==scope||receipt.session.id!==sessionId)fail('conflict','operation id was already used for another import command');const persisted=required(journal,'integrity','committed publish receipt has no import journal');const result=sessionFromRow(persisted);if(JSON.stringify(result)!==JSON.stringify(receipt.session))fail('integrity','committed publish receipt and import journal differ');const guard=prepareExactReplayGuard(db,operationId,'publish',receiptEvidence,persisted,result);return Object.freeze({items:Object.freeze([guard]) as readonly [typeof guard],result})}
  const row=required(journal,'authorization','import session is unavailable');const session=sessionFromRow(row)
  if(!sameScope(session.scope,authInput.scope)||!sameAuthority(session.requiredAuthority,authInput.requiredAuthority)||session.authorizationPolicyVersion!==policy)fail('authorization','import session is unavailable');if(session.planHash!==command.expectedPlanHash||session.manifestHash!==command.expectedManifestHash)fail('stale-plan','command plan evidence differs from session');if(session.journalVersion!==command.expectedJournalVersion||session.nextSection!==command.expectedSection||session.nextOffset!==command.expectedOffset||session.state!=='staged'||session.nextSection!==null||session.nextOffset!==0)fail('stale-journal','import is not staged for publication')
  const ledger=d1Ledger(row,session),counts=affectedCounts(ledger),extra=ledger.flatMap(({staged})=>staged.mutations.flatMap((raw)=>{const mutation=parseMutation(raw);return mutation.kind==='type'?normalizeContentTypeDefinition(mutationAfter(mutation.record).definition as ContentTypeDefinition).taxonomies:[]})),{snapshot,own}=await readDestinationCorpusEvidence(db,session.scope,extra);if(await hashDestinationCorpus(own)!==session.destinationCorpusVersion)fail('stale-plan','destination corpus changed after staging');const predictedSnapshot=predictPostPublishSnapshot(snapshot,ledger,session),predicted=await hashDestinationCorpus(predictedSnapshot),result:ContentImportSession=Object.freeze({...session,state:'published',publishedCorpusVersion:predicted,journalVersion:String(Number(session.journalVersion)+1),nextSection:null,nextOffset:0})
  const changed=statusesChangedBy('publish',ledger);await assertNoneLeftBehind(db,changed,session.scope)
  const payload=rowJson(row.payload),storedPayload=JSON.stringify(schemaValue(payload)),nextPayload=JSON.stringify(schemaValue({...payload,session:result})),committedPayload=JSON.stringify(schemaValue({kind:'publish',commandHash,principalScope:scope,session:result})),now=new Date().toISOString()
  const mutationStatements=ledger.reduce<number>((count,{staged})=>count+staged.mutations.reduce<number>((sum,mutation)=>sum+publishMutationStatementCount(mutation,predictedSnapshot),0),0)
  assertD1CorpusCountGuardBindBudget(snapshot)
  const corpusGuards = planD1CorpusGuards(snapshot)
  const predictedCorpusGuards = planD1CorpusGuards(predictedSnapshot)
  assertD1StatementBudget('publish', 3 + corpusGuards.count + mutationStatements + predictedCorpusGuards.count)
  const items:D1BatchItem[]=[]
  items.push(...corpusGuards.prepare(db));items.push(db.prepare(sql`SELECT CASE WHEN EXISTS (SELECT 1 FROM content_import_journal WHERE import_id=${sessionId} AND host_session_id=${session.staging.hostSessionId} AND plan_hash=${session.planHash} AND manifest_hash=${session.manifestHash} AND state='staged' AND version=${Number(session.journalVersion)} AND next_section IS NULL AND next_offset=0 AND payload=${storedPayload}) ${d1NoneLeftBehind(changed,session.scope)} THEN 1 ELSE json_extract('not-json','$') END AS ok`))
  for(const phase of ['versions','canonical'] as const)for(const {staged} of ledger)for(const mutation of staged.mutations)preparePublishMutation(items,db,session,mutation,now,phase,predictedSnapshot)
  items.push(...predictedCorpusGuards.prepare(db))
  items.push(db.prepare(sql`UPDATE content_import_journal SET state='published',version=version+1,high_water_mark=${predicted},payload=${nextPayload},updated_at=${now} WHERE import_id=${sessionId} AND host_session_id=${session.staging.hostSessionId} AND plan_hash=${session.planHash} AND manifest_hash=${session.manifestHash} AND state='staged' AND version=${Number(session.journalVersion)} AND next_section IS NULL AND next_offset=0 AND payload=${storedPayload}`))
  items.push(db.prepare(sql`INSERT INTO content_lifecycle_journal (id,operation_id,kind,state,payload,created_at,updated_at) VALUES (${crypto.randomUUID()},${operationId},'content:import:publish','committed',CASE WHEN EXISTS (SELECT 1 FROM content_import_journal WHERE import_id=${sessionId} AND host_session_id=${session.staging.hostSessionId} AND plan_hash=${session.planHash} AND manifest_hash=${session.manifestHash} AND state='published' AND version=${Number(session.journalVersion)+1} AND next_section IS NULL AND next_offset=0 AND high_water_mark=${predicted} AND payload=${nextPayload}) THEN ${committedPayload} ELSE json_extract('not-json','$') END,${now},${now})`))
  return Object.freeze({items:Object.freeze(items) as unknown as unknown as readonly [D1BatchItem,...D1BatchItem[]],result,affectedCounts:counts})
}

export async function publishContentImport(tx:ContentTransaction,actor:Actor,journal:ContentImportJournal,authorization:ContentImportAuthorization,onChange:OnContentImportChange|undefined,sessionIdInput:string,command:ContentImportCommand):Promise<ContentImportSession>{
  assertActiveContentTransaction(tx);const sessionId=boundedString(sessionIdInput,'sessionId',128),commandHash=await canonicalCommandHash('publish',sessionId,actor,command),claim=await journal.claimCommand(tx,sessionId,actor,'publish',command,commandHash,authorization)
  if(claim.kind==='conflict')throw new ContentImportError('conflict','operation id was already used for another import command');if(claim.kind==='replay')return claim.session
  const session=claim.session;if(!session)throw new ContentImportError('integrity','publish claim did not return session');if(session.state!=='staged'||session.nextSection!==null||session.nextOffset!==0)fail('stale-journal','import is not staged for publication')
  await lockContentDefinitions(tx,'type');await lockContentDefinitions(tx,'status')
  if(await destinationCorpusVersion(tx,session.scope)!==session.destinationCorpusVersion)fail('stale-plan','destination corpus changed after staging')
  const ledger=await readValidatedLedger(tx,journal,session),counts=affectedCounts(ledger),predictedPublishedCorpus=await predictPublishedContentImportCorpus(tx,session)
  await assertNoneLeftBehind(tx,statusesChangedBy('publish',ledger),session.scope)
  for(const {staged} of ledger)for(const mutation of staged.mutations)await applyStagedMutation(tx,session,mutation)
  const publishedCorpus=await destinationCorpusVersion(tx,session.scope)
  if(publishedCorpus!==predictedPublishedCorpus)fail('integrity','predicted published corpus differs from committed publication')
  const result:ContentImportSession=Object.freeze({...session,state:'published',publishedCorpusVersion:publishedCorpus,nextSection:null,nextOffset:0}),event=lifecycleEvent('published',command.operationId,result,actor,counts);await saveAlong(tx,onChange?.(event));await journal.completeCommand(tx,session.id,'publish',command,commandHash,result);return result
}

/**
 * Prove the exact read and batch-item cost of rolling back one predicted D1
 * import coordinate. This prepares inert statements only; the host remains the
 * sole owner of batch submission.
 */
export async function estimateRollbackContentImportD1(
  db:ContentImportD1PreparationDb,
  actor:Actor,
  authorization:ContentImportAuthorization,
  predictedSession:ContentImportSession,
  command:ContentImportCommand,
):Promise<ContentImportD1RollbackEstimate>{
  assertD1Scope(predictedSession.scope)
  const predicted=schemaValue(predictedSession,'predictedSession') as unknown as ContentImportSession
  if(command.expectedPlanHash!==predicted.planHash||command.expectedManifestHash!==predicted.manifestHash||!sameScope(command.scope,predicted.scope)||!sameAuthority(command.requiredAuthority,predicted.requiredAuthority)||command.expectedAuthorizationPolicyVersion!==predicted.authorizationPolicyVersion||command.expectedJournalVersion!==predicted.journalVersion||command.expectedSection!==predicted.nextSection||command.expectedOffset!==predicted.nextOffset)fail('stale-journal','rollback estimate command does not match predicted coordinate')
  if(predicted.state!=='validated'&&predicted.state!=='applying'&&predicted.state!=='staged')fail('stale-journal','published or terminal imports cannot use staged rollback')
  const coordinateHash=await canonicalContentMigrationHash(schemaValue(predicted,'predictedSession'))
  const persisted=await readJournalRow(db,predicted.id)
  if(persisted){
    const current=sessionFromRow(persisted)
    const exact=JSON.stringify(current)===JSON.stringify(predicted)
    const predecessor=current.id===predicted.id&&current.planHash===predicted.planHash&&current.manifestHash===predicted.manifestHash&&current.staging.hostSessionId===predicted.staging.hostSessionId&&current.authorizationPolicyVersion===predicted.authorizationPolicyVersion&&sameScope(current.scope,predicted.scope)&&sameAuthority(current.requiredAuthority,predicted.requiredAuthority)&&Number(predicted.journalVersion)===Number(current.journalVersion)+1
    if(!exact&&!predecessor)fail('stale-journal','predicted rollback coordinate differs from persisted import lineage')
    if(exact){
      let preflightQueries=1
      const countingDb:ContentImportD1PreparationDb=Object.freeze({
        execute:async(query:SQLWrapper)=>{preflightQueries++;return db.execute(query)},
        prepare:<Row=unknown>(query:SQLWrapper)=>db.prepare<Row>(query),
      })
      const contribution=await prepareRollbackContentImportD1(countingDb,actor,authorization,predicted.id,command)
      return Object.freeze({preflightQueries,contributionItems:contribution.items.length,coordinateHash})
    }
  }else if(predicted.journalVersion!=='0')fail('stale-journal','predicted rollback coordinate has no import lineage')
  // Pre-commit admission: start/resume builders may ask for the cleanup cost of
  // their predicted next coordinate before that coordinate exists durably. The
  // rollback shape is package-owned and fixed at eight atomic items; three reads
  // conservatively cover authorization/receipt/journal validation on cleanup.
  return Object.freeze({preflightQueries:3,contributionItems:8,coordinateHash})
}

/** Prepare a staged content-import rollback for one host-owned atomic D1 batch. */
export async function prepareRollbackContentImportD1(
  db:ContentImportD1PreparationDb,
  actor:Actor,
  authorization:ContentImportAuthorization,
  sessionIdInput:string,
  command:ContentImportCommand,
):Promise<ContentImportD1TerminalContribution>{
  assertD1Scope(command.scope)
  const sessionId=boundedString(sessionIdInput,'sessionId',128),operationId=boundedString(command.operationId,'operationId',256),authInput=authorizationInputFromCommand(command)
  const policy=await assertImportAuthorized(db,actor,authorization,'rollback',authInput)
  if(policy!==command.expectedAuthorizationPolicyVersion)fail('authorization','import scope is unavailable')
  const commandHash=await canonicalCommandHash('rollback',sessionId,actor,command),scope=principalScope(actor),receiptEvidence=await readReceiptEvidence(db,operationId),receipt=receiptEvidence?.receipt
  if(receipt&&receiptEvidence){
    if(receipt.kind!=='rollback'||receipt.commandHash!==commandHash||receipt.principalScope!==scope||receipt.session.id!==sessionId)fail('conflict','operation id was already used for another import command')
    const persisted=required(await readJournalRow(db,sessionId),'integrity','committed rollback receipt has no import journal')
    const result=sessionFromRow(persisted);if(JSON.stringify(result)!==JSON.stringify(receipt.session))fail('integrity','committed rollback receipt and import journal differ')
    const guard=prepareExactReplayGuard(db,operationId,'rollback',receiptEvidence,persisted,result),ledgerGuard=db.prepare(sql`SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM content_lifecycle_journal WHERE kind='content:import:batch' AND json_extract(payload,'$.sessionId')=${sessionId}) THEN 1 ELSE json_extract('not-json','$') END AS ok`)
    return Object.freeze({items:Object.freeze([guard,ledgerGuard]) as readonly [typeof guard,typeof ledgerGuard],result})
  }
  const row=required(await readJournalRow(db,sessionId),'authorization','import session is unavailable')
  const session=sessionFromRow(row)
  if(!sameScope(session.scope,authInput.scope)||!sameAuthority(session.requiredAuthority,authInput.requiredAuthority)||session.authorizationPolicyVersion!==policy)fail('authorization','import session is unavailable')
  if(session.planHash!==command.expectedPlanHash||session.manifestHash!==command.expectedManifestHash)fail('stale-plan','command plan evidence differs from session')
  if(session.journalVersion!==command.expectedJournalVersion||session.nextSection!==command.expectedSection||session.nextOffset!==command.expectedOffset)fail('stale-journal','journal coordinate changed')
  if(session.state!=='validated'&&session.state!=='applying'&&session.state!=='staged')fail('stale-journal','published or terminal imports cannot use staged rollback')
  const ledger=d1Ledger(row,session),counts=affectedCounts(ledger),payload=rowJson(row.payload),storedPayload=JSON.stringify(schemaValue(payload)),result:ContentImportSession=Object.freeze({...session,state:'rolledBack',journalVersion:String(Number(session.journalVersion)+1),nextSection:null,nextOffset:0})
  const nextPayload=JSON.stringify(schemaValue({...payload,session:result,batches:[]})),pendingPayload=JSON.stringify(schemaValue({kind:'rollback',commandHash,principalScope:scope})),committedPayload=JSON.stringify(schemaValue({kind:'rollback',commandHash,principalScope:scope,session:result})),now=new Date().toISOString(),items:D1BatchItem[]=[]
  addChecked(items,db,sql`INSERT INTO content_lifecycle_journal (id,operation_id,kind,state,payload,created_at,updated_at) VALUES (${crypto.randomUUID()},${operationId},'content:import:rollback','pending',${pendingPayload},${now},${now})`)
  addChecked(items,db,sql`UPDATE content_import_journal SET state='rolledBack',version=version+1,next_section=NULL,next_offset=0,payload=${nextPayload},updated_at=${now} WHERE import_id=${sessionId} AND host_session_id=${session.staging.hostSessionId} AND plan_hash=${session.planHash} AND manifest_hash=${session.manifestHash} AND state=${session.state} AND version=${Number(session.journalVersion)} AND next_section ${session.nextSection===null?sql`IS NULL`:sql`=${session.nextSection}`} AND next_offset=${session.nextOffset} AND payload=${storedPayload}`)
  addChecked(items,db,sql`DELETE FROM content_lifecycle_journal WHERE kind='content:import:batch' AND json_extract(payload,'$.sessionId')=${sessionId} AND json_extract(payload,'$.planHash')=${session.planHash} AND json_extract(payload,'$.manifestHash')=${session.manifestHash}`,ledger.length)
  addChecked(items,db,sql`UPDATE content_lifecycle_journal SET state='committed',payload=${committedPayload},updated_at=${now} WHERE operation_id=${operationId} AND kind='content:import:rollback' AND state='pending' AND payload=${pendingPayload}`)
  return Object.freeze({items:Object.freeze(items) as unknown as unknown as readonly [D1BatchItem,...D1BatchItem[]],result,affectedCounts:counts})
}

export async function rollbackContentImport(tx:ContentTransaction,actor:Actor,journal:ContentImportJournal,authorization:ContentImportAuthorization,onChange:OnContentImportChange|undefined,sessionIdInput:string,command:ContentImportCommand):Promise<ContentImportSession>{
  assertActiveContentTransaction(tx);const sessionId=boundedString(sessionIdInput,'sessionId',128),commandHash=await canonicalCommandHash('rollback',sessionId,actor,command),claim=await journal.claimCommand(tx,sessionId,actor,'rollback',command,commandHash,authorization)
  if(claim.kind==='conflict')throw new ContentImportError('conflict','operation id was already used for another import command');if(claim.kind==='replay')return claim.session
  const session=claim.session;if(!session)throw new ContentImportError('integrity','rollback claim did not return session');if(session.state!=='validated'&&session.state!=='applying'&&session.state!=='staged')fail('stale-journal','published or terminal imports cannot use staged rollback')
  const ledger=await readValidatedLedger(tx,journal,session),counts=affectedCounts(ledger);for(const item of ledger)void stagedBatchFromValue(schemaValue(item.staged))
  const result:ContentImportSession=Object.freeze({...session,state:'rolledBack',nextSection:null,nextOffset:0}),event=lifecycleEvent('rolledBack',command.operationId,result,actor,counts);await saveAlong(tx,onChange?.(event));await journal.completeCommand(tx,session.id,'rollback',command,commandHash,result);return result
}

function reversePlanMaterial(plan:Omit<ContentPublishedReversePlan,'reversePlanHash'>):ContentSchemaValue{return schemaValue(plan)}
async function assertReversePlanHash(plan:ContentPublishedReversePlan):Promise<void>{const {reversePlanHash,...rest}=plan;if(await canonicalContentMigrationHash(reversePlanMaterial(rest))!==reversePlanHash)fail('integrity','published reverse plan hash is invalid')}
export async function planPublishedContentImportReverse(tx:ContentTransaction,actor:Actor,journal:ContentImportJournal,authorization:ContentImportAuthorization,sessionIdInput:string,authorizationInput:ContentImportAuthorizationInput):Promise<ContentPublishedReversePlan>{
  assertActiveContentTransaction(tx);const sessionId=boundedString(sessionIdInput,'sessionId',128),scope=stableScope(authorizationInput.scope),requiredAuthority=stableAuthority(authorizationInput.requiredAuthority),policy=await assertImportAuthorized(tx,actor,authorization,'reversePublished',{scope,requiredAuthority,...(authorizationInput.expectedPolicyVersion?{expectedPolicyVersion:authorizationInput.expectedPolicyVersion}:{})});if(authorizationInput.expectedPolicyVersion!==undefined&&policy!==authorizationInput.expectedPolicyVersion)fail('authorization','import scope is unavailable')
  const session=await journal.get(tx,sessionId,actor);if(session.state!=='published')fail('stale-journal','import is not published');if(!sameScope(scope,session.scope)||!sameAuthority(requiredAuthority,session.requiredAuthority)||policy!==session.authorizationPolicyVersion)fail('authorization','import scope is unavailable');if(!session.publishedCorpusVersion)throw new ContentImportError('integrity','published import has no corpus high-water mark')
  const publishedCorpusVersion=session.publishedCorpusVersion,currentPublishedCorpus=await destinationCorpusVersion(tx,scope);if(currentPublishedCorpus!==publishedCorpusVersion)fail('stale-plan','published corpus changed after import')
  const ledger=await readValidatedLedger(tx,journal,session),hash=await beforeImageHash(ledger),counts=affectedCounts(ledger),rest:Omit<ContentPublishedReversePlan,'reversePlanHash'>={sessionId,originalPlanHash:session.planHash,manifestHash:session.manifestHash,publishedCorpusVersion,beforeImageHash:hash,affectedCounts:counts,scope,requiredAuthority,authorizationPolicyVersion:policy}
  return Object.freeze({reversePlanHash:await canonicalContentMigrationHash(reversePlanMaterial(rest)),...rest})
}

/** Plan reversal of a published content import using read-only native D1 evidence. */
export async function planPublishedContentImportReverseD1(
  db:Pick<D1Client<ContentSchema>,'execute'>,
  actor:Actor,
  authorization:ContentImportAuthorization,
  sessionIdInput:string,
  authorizationInput:ContentImportAuthorizationInput,
):Promise<ContentPublishedReversePlan>{
  const sessionId=boundedString(sessionIdInput,'sessionId',128),scope=assertD1Scope(authorizationInput.scope),requiredAuthority=stableAuthority(authorizationInput.requiredAuthority)
  const policy=await assertImportAuthorized(db,actor,authorization,'reversePublished',{scope,requiredAuthority,...(authorizationInput.expectedPolicyVersion?{expectedPolicyVersion:authorizationInput.expectedPolicyVersion}:{})})
  if(authorizationInput.expectedPolicyVersion!==undefined&&policy!==authorizationInput.expectedPolicyVersion)fail('authorization','import scope is unavailable')
  const row=required(await readJournalRow(db,sessionId),'authorization','import session is unavailable'),session=sessionFromRow(row),payload=rowJson(row.payload),storedSession=payload.session
  if(JSON.stringify(schemaValue(storedSession,'journal.session'))!==JSON.stringify(schemaValue(session,'session')))fail('integrity','retained published import evidence differs from journal')
  if(session.state!=='published')fail('stale-journal','import is not published')
  if(!sameScope(scope,session.scope)||!sameAuthority(requiredAuthority,session.requiredAuthority)||policy!==session.authorizationPolicyVersion)fail('authorization','import scope is unavailable')
  const publishedCorpusVersion:string=required(session.publishedCorpusVersion,'integrity','published import has no corpus high-water mark') as string
  if(await destinationCorpusVersion(db,scope)!==publishedCorpusVersion)fail('stale-plan','published corpus changed after import')
  const ledger=d1Ledger(row,session),rest:Omit<ContentPublishedReversePlan,'reversePlanHash'>={sessionId,originalPlanHash:session.planHash,manifestHash:session.manifestHash,publishedCorpusVersion,beforeImageHash:await beforeImageHash(ledger),affectedCounts:affectedCounts(ledger),scope,requiredAuthority,authorizationPolicyVersion:policy}
  return Object.freeze({reversePlanHash:await canonicalContentMigrationHash(reversePlanMaterial(rest)),...rest})
}

function predictPrePublishSnapshot(snapshot:ContentDestinationCorpusSnapshot,ledger:readonly {batch:number;staged:StagedBatch}[]):ContentDestinationCorpusSnapshot{
  let types=snapshot.types,statuses=snapshot.statuses,versions=snapshot.versions,terms=snapshot.terms,entries=snapshot.entries,assignments=snapshot.assignments,revisions=snapshot.revisions
  for(const {staged} of [...ledger].reverse())for(const raw of [...staged.mutations].reverse()){
    const mutation=parseMutation(raw);if(mutation.action==='preserve'||mutation.action==='noop')continue
    if(mutation.kind==='type'||mutation.kind==='status'){
      const after=mutationAfter(mutation.record),definitionKey=String(after.key),before=plain(mutation.record.before,'definition.before'),beforeCurrent=before.current===null?null:canonicalDefinitionRow(plain(before.current,'definition.before.current'))
      if(mutation.kind==='type')types=replaceCorpusRow(types,(row)=>String(row.key),definitionKey,beforeCurrent);else statuses=replaceCorpusRow(statuses,(row)=>String(row.key),definitionKey,beforeCurrent)
      const retained=new Set(array(before.versions,'definition.before.versions',1000).map((value)=>Number(plain(value,'definition.before.version').revision))),inserted=new Set(array(after.versions,'definition.versions',1000).map((value)=>Number(plain(value,'definition.version').revision)).filter((revision)=>!retained.has(revision)).map((revision)=>`${mutation.kind}:${definitionKey}:${revision}`));versions=Object.freeze(versions.filter((value)=>{const row=plain(value,'definition.version');return !inserted.has(`${row.kind}:${row.key}:${Number(row.revision)}`)}));continue
    }
    if(mutation.kind==='term'){const id=String(mutation.record.destId),before=mutationBefore(mutation.record);terms=replaceCorpusRow(terms,(row)=>String(row.id),id,before===null?null:canonicalTermRow(plain(before,'term.before')));continue}
    if(mutation.kind==='entry'){const id=String(mutation.record.destId),before=mutationBefore(mutation.record);entries=replaceCorpusRow(entries,(row)=>String(row.id),id,before===null?null:canonicalEntryRow(plain(before,'entry.before')));assignments=assignments.filter((value)=>String(plain(value,'assignment').entryId)!==id);if(before!==null)assignments=Object.freeze([...assignments,...array(mutation.record.beforeTermIds??[],'entry.beforeTermIds',10000).map((termId)=>schemaValue({entryId:id,termId:String(termId)}))].sort((a,b)=>{const left=plain(a,'assignment'),right=plain(b,'assignment');return `${left.entryId}:${left.termId}`.localeCompare(`${right.entryId}:${right.termId}`)}));continue}
    const id=String(mutation.record.destId),before=mutationBefore(mutation.record);revisions=replaceCorpusRow(revisions,(row)=>String(row.id),id,before===null?null:canonicalRevisionRow(plain(before,'revision.before')))
  }
  const statusKeys=Object.freeze(statuses.map((value)=>String(plain(value,'status').key)).sort()),taxonomyKeys=Object.freeze([...new Set(types.flatMap((value)=>normalizeContentTypeDefinition(plain(value,'type').definition as ContentTypeDefinition).taxonomies))].sort())
  terms=projectTermsToTaxonomies(terms,taxonomyKeys)
  return Object.freeze({...snapshot,statusKeys,taxonomyKeys,types,statuses,versions,terms,entries,assignments,revisions})
}

function d1CorpusCountGuardBindCount(snapshot:ContentDestinationCorpusSnapshot):number{const expectedCountBinds=3+(snapshot.mappedTypeKeys.length+snapshot.statusKeys.length>0?1:0)+(snapshot.taxonomyKeys.length>0?1:0)+(snapshot.entries.length>0?2:0);return snapshot.mappedTypeKeys.length*3+snapshot.statusKeys.length+snapshot.taxonomyKeys.length+snapshot.entries.length*2+expectedCountBinds}
function assertD1CorpusCountGuardBindBudget(snapshot:ContentDestinationCorpusSnapshot):void{const count=d1CorpusCountGuardBindCount(snapshot);if(count>CONTENT_IMPORT_D1_BIND_BUDGET)fail('limit',`exact D1 corpus count guard requires ${count} bind parameters; maximum is ${CONTENT_IMPORT_D1_BIND_BUDGET}`,'d1BindParameters')}
function d1CorpusCountGuard(db:ContentImportD1PreparationDb,snapshot:ContentDestinationCorpusSnapshot):D1BatchItem{
  assertD1CorpusCountGuardBindBudget(snapshot)
  const checks:SQLWrapper[]=[sql`(SELECT COUNT(*) FROM content_type_definitions WHERE key IN (${sqlList(snapshot.mappedTypeKeys)}))=${snapshot.types.length}`,sql`(SELECT COUNT(*) FROM content_status_definitions)=${snapshot.statuses.length}`,sql`(SELECT COUNT(*) FROM content_entries WHERE type IN (${sqlList(snapshot.mappedTypeKeys)}))=${snapshot.entries.length}`]
  const definitionKeys=[...snapshot.mappedTypeKeys.map((value)=>`type:${value}`),...snapshot.statusKeys.map((value)=>`status:${value}`)];if(definitionKeys.length)checks.push(sql`(SELECT COUNT(*) FROM content_definition_versions WHERE (definition_kind||':'||definition_key) IN (${sqlList(definitionKeys)}))=${snapshot.versions.length}`)
  if(snapshot.taxonomyKeys.length)checks.push(sql`(SELECT COUNT(*) FROM content_terms WHERE taxonomy IN (${sqlList(snapshot.taxonomyKeys)}))=${snapshot.terms.length}`)
  const entryIds=snapshot.entries.map((value)=>String(plain(value,'corpus.entry').id));if(entryIds.length)checks.push(sql`(SELECT COUNT(*) FROM content_entry_terms WHERE entry_id IN (${sqlList(entryIds)}))=${snapshot.assignments.length}`,sql`(SELECT COUNT(*) FROM content_revisions WHERE entry_id IN (${sqlList(entryIds)}))=${snapshot.revisions.length}`)
  return db.prepare(sql`SELECT CASE WHEN ${sql.join(checks,sql` AND `)} THEN 1 ELSE json_extract('not-json','$') END AS ok`)
}

function d1JsonValueEqual(left:SQLWrapper,right:SQLWrapper):SQLWrapper{return sql`(NOT EXISTS (SELECT fullkey,type,atom FROM json_tree(${left}) EXCEPT SELECT fullkey,type,atom FROM json_tree(${right})) AND NOT EXISTS (SELECT fullkey,type,atom FROM json_tree(${right}) EXCEPT SELECT fullkey,type,atom FROM json_tree(${left})))`}
function d1ExactJsonSet(expected: readonly ContentSchemaValue[], current: SQLWrapper): SQLWrapper {
  const bytes = JSON.stringify(expected)
  return sql`(WITH expected_rows(value) AS (SELECT value FROM json_each(${bytes})), actual_rows(value) AS (${current})
    SELECT (SELECT COUNT(*) FROM actual_rows) = (SELECT COUNT(*) FROM expected_rows)
      AND NOT EXISTS (SELECT 1 FROM expected_rows expected WHERE NOT EXISTS
        (SELECT 1 FROM actual_rows actual WHERE ${d1JsonValueEqual(sql`expected.value`, sql`actual.value`)}))
      AND NOT EXISTS (SELECT 1 FROM actual_rows actual WHERE NOT EXISTS
        (SELECT 1 FROM expected_rows expected WHERE ${d1JsonValueEqual(sql`actual.value`, sql`expected.value`)})))`
}
function d1CompactCorpusPredicate(snapshot:ContentDestinationCorpusSnapshot):SQLWrapper{
  const typeKeys=JSON.stringify(snapshot.mappedTypeKeys),statusKeys=JSON.stringify(snapshot.statusKeys),taxonomyKeys=JSON.stringify(snapshot.taxonomyKeys),entryIds=JSON.stringify(snapshot.entries.map((value)=>String(plain(value,'corpus.entry').id))),definitionKeys=JSON.stringify([...snapshot.mappedTypeKeys.map((value)=>`type:${value}`),...snapshot.statusKeys.map((value)=>`status:${value}`)])
  return sql.join([
    d1ExactJsonSet(snapshot.types,sql`SELECT json_object('active',json(CASE WHEN active THEN 'true' ELSE 'false' END),'canonicalHash',canonical_hash,'currentRevision',current_revision,'definition',json(definition),'key',key,'origin',origin,'shadowedDbVersion',shadowed_db_version,'version',version) FROM content_type_definitions WHERE key IN (SELECT value FROM json_each(${typeKeys}))`),
    d1ExactJsonSet(snapshot.statuses,sql`SELECT json_object('active',json(CASE WHEN active THEN 'true' ELSE 'false' END),'canonicalHash',canonical_hash,'currentRevision',current_revision,'definition',json(definition),'key',key,'origin',origin,'shadowedDbVersion',shadowed_db_version,'version',version) FROM content_status_definitions`),
    d1ExactJsonSet(snapshot.versions,sql`SELECT json_object('canonicalHash',canonical_hash,'createdAt',created_at,'definition',json(definition),'key',definition_key,'kind',definition_kind,'origin',origin,'revision',revision) FROM content_definition_versions WHERE (definition_kind||':'||definition_key) IN (SELECT value FROM json_each(${definitionKeys}))`),
    d1ExactJsonSet(snapshot.entries,sql`SELECT json_object('author',author,'body',body,'commentStatus',comment_status,'createdAt',created_at,'deletedAt',deleted_at,'excerpt',excerpt,'featuredMedia',CASE WHEN featured_media IS NULL THEN NULL ELSE json(featured_media) END,'format',format,'hostSessionId',host_session_id,'id',id,'lastEditedBy',last_edited_by,'menuOrder',menu_order,'parentId',parent_id,'pingStatus',ping_status,'publishedAt',published_at,'slug',slug,'status',status,'sticky',json(CASE WHEN sticky THEN 'true' ELSE 'false' END),'statusDefinitionRevision',status_definition_revision,'templateKey',template_key,'title',title,'type',type,'typeDefinitionRevision',type_definition_revision,'updatedAt',updated_at,'visibility',visibility) FROM content_entries WHERE type IN (SELECT value FROM json_each(${typeKeys}))`),
    d1ExactJsonSet(snapshot.assignments,sql`SELECT json_object('entryId',entry_id,'termId',term_id) FROM content_entry_terms WHERE entry_id IN (SELECT value FROM json_each(${entryIds}))`),
    d1ExactJsonSet(snapshot.terms,sql`SELECT json_object('createdAt',created_at,'depth',depth,'hostSessionId',host_session_id,'id',id,'name',name,'parentId',parent_id,'slug',slug,'taxonomy',taxonomy) FROM content_terms WHERE taxonomy IN (SELECT value FROM json_each(${taxonomyKeys}))`),
    d1ExactJsonSet(snapshot.revisions,sql`SELECT json_object('body',body,'createdAt',created_at,'editor',editor,'entryId',entry_id,'hostSessionId',host_session_id,'id',id,'slug',slug,'snapshot',CASE WHEN snapshot IS NULL THEN NULL ELSE json(snapshot) END,'termIds',json(term_ids),'title',title,'type',type) FROM content_revisions WHERE entry_id IN (SELECT value FROM json_each(${entryIds}))`),
  ],sql` AND `)
}
function d1BindingFits(value: unknown): boolean {
  return typeof value !== 'string' || d1Encoder.encode(value).byteLength <= CONTENT_IMPORT_D1_VALUE_BYTES
}

function d1CorpusAssertion(predicate: SQLWrapper): SQL {
  return sql`SELECT CASE WHEN ${predicate} THEN 1 ELSE json_extract('not-json','$') END AS ok`
}

function d1GuardBindingsFit(statement: SQL): boolean {
  const { params } = d1Dialect.sqlToQuery(statement)
  return params.length <= CONTENT_IMPORT_D1_BIND_BUDGET && params.every(d1BindingFits)
}

function planD1CorpusGuards(
  snapshot: ContentDestinationCorpusSnapshot,
  definitionBeforeImage?: SQLWrapper,
): {
  count: number
  prepare(db: ContentImportD1PreparationDb): readonly D1BatchItem[]
} {
  const semantic = d1CompactCorpusPredicate(snapshot)
  const assertions = definitionBeforeImage ? [d1CorpusAssertion(definitionBeforeImage)] : []
  if (definitionBeforeImage) {
    const combined = d1CorpusAssertion(sql`${semantic} AND ${definitionBeforeImage}`)
    if (d1GuardBindingsFit(combined)) return { count: 1, prepare: db => [db.prepare(combined)] }
  }

  const compact = d1CorpusAssertion(semantic)
  if (d1GuardBindingsFit(compact)) {
    return { count: 1 + assertions.length, prepare: db => [db.prepare(compact), ...assertions.map(statement => db.prepare(statement))] }
  }

  assertD1CorpusCountGuardBindBudget(snapshot)
  const sections = [snapshot.types, snapshot.statuses, snapshot.versions, snapshot.terms,
    snapshot.entries, snapshot.assignments, snapshot.revisions]
  for (const section of sections) {
    for (const entry of section) {
      const row = plain(entry, 'corpus')
      if (Object.values(row).some(value => !d1BindingFits(typeof value === 'object' ? JSON.stringify(value) : value))) {
        fail('limit', 'a destination corpus row exceeds the D1 bound value limit', 'd1BindingBytes')
      }
    }
  }
  return {
    count: exactCorpusGuardCount(snapshot) + assertions.length,
    prepare: db => [...d1ExactCorpusGuards(db, snapshot), ...assertions.map(statement => db.prepare(statement))],
  }
}

function d1ExactCorpusGuards(db:ContentImportD1PreparationDb,snapshot:ContentDestinationCorpusSnapshot):readonly D1BatchItem[]{
  const items:D1BatchItem[]=[d1CorpusCountGuard(db,snapshot)],guard=(predicate:SQLWrapper):void=>{items.push(db.prepare(sql`SELECT CASE WHEN EXISTS (SELECT 1 WHERE ${predicate}) THEN 1 ELSE json_extract('not-json','$') END AS ok`))}
  for(const value of snapshot.types){const row=plain(value,'corpus.type');guard(sql`EXISTS (SELECT 1 FROM content_type_definitions WHERE key=${String(row.key)} AND origin=${String(row.origin)} AND version=${Number(row.version)} AND active=${boolValue(row.active)} AND current_revision=${Number(row.currentRevision)} AND canonical_hash=${String(row.canonicalHash)} AND json(definition)=json(${JSON.stringify(row.definition)}) AND shadowed_db_version IS ${row.shadowedDbVersion===null?null:Number(row.shadowedDbVersion)})`)}
  for(const value of snapshot.statuses){const row=plain(value,'corpus.status');guard(sql`EXISTS (SELECT 1 FROM content_status_definitions WHERE key=${String(row.key)} AND origin=${String(row.origin)} AND version=${Number(row.version)} AND active=${boolValue(row.active)} AND current_revision=${Number(row.currentRevision)} AND canonical_hash=${String(row.canonicalHash)} AND json(definition)=json(${JSON.stringify(row.definition)}) AND shadowed_db_version IS ${row.shadowedDbVersion===null?null:Number(row.shadowedDbVersion)})`)}
  for(const value of snapshot.versions){const row=plain(value,'corpus.version');guard(sql`EXISTS (SELECT 1 FROM content_definition_versions WHERE definition_kind=${String(row.kind)} AND definition_key=${String(row.key)} AND revision=${Number(row.revision)} AND canonical_hash=${String(row.canonicalHash)} AND json(definition)=json(${JSON.stringify(row.definition)}) AND origin=${String(row.origin)} AND created_at=${String(row.createdAt)})`)}
  for(const value of snapshot.terms){const row=plain(value,'corpus.term');guard(sql`EXISTS (SELECT 1 FROM content_terms WHERE id=${String(row.id)} AND taxonomy=${String(row.taxonomy)} AND slug=${String(row.slug)} AND name=${String(row.name)} AND parent_id IS ${row.parentId===null?null:String(row.parentId)} AND depth=${Number(row.depth)} AND created_at=${String(row.createdAt)} AND host_session_id IS ${row.hostSessionId===null?null:String(row.hostSessionId)})`)}
  for(const value of snapshot.entries){const row=plain(value,'corpus.entry');guard(sql`EXISTS (SELECT 1 FROM content_entries WHERE id=${String(row.id)} AND slug=${String(row.slug)} AND type=${String(row.type)} AND title=${String(row.title)} AND body=${String(row.body)} AND status=${String(row.status)} AND visibility=${String(row.visibility)} AND published_at IS ${row.publishedAt===null?null:String(row.publishedAt)} AND author=${String(row.author)} AND created_at=${String(row.createdAt)} AND updated_at=${String(row.updatedAt)} AND parent_id IS ${row.parentId===null?null:String(row.parentId)} AND menu_order=${Number(row.menuOrder)} AND template_key IS ${row.templateKey===null?null:String(row.templateKey)} AND excerpt=${String(row.excerpt)} AND featured_media IS ${row.featuredMedia===null?null:JSON.stringify(row.featuredMedia)} AND comment_status=${String(row.commentStatus)} AND ping_status=${String(row.pingStatus)} AND sticky=${boolValue(row.sticky)} AND format IS ${row.format===null?null:String(row.format)} AND deleted_at IS ${row.deletedAt===null?null:String(row.deletedAt)} AND last_edited_by=${String(row.lastEditedBy)} AND type_definition_revision=${Number(row.typeDefinitionRevision)} AND status_definition_revision=${Number(row.statusDefinitionRevision)} AND host_session_id IS ${row.hostSessionId===null?null:String(row.hostSessionId)})`)}
  for(const value of snapshot.assignments){const row=plain(value,'corpus.assignment');guard(sql`EXISTS (SELECT 1 FROM content_entry_terms WHERE entry_id=${String(row.entryId)} AND term_id=${String(row.termId)})`)}
  for(const value of snapshot.revisions){const row=plain(value,'corpus.revision');guard(sql`EXISTS (SELECT 1 FROM content_revisions WHERE id=${String(row.id)} AND entry_id=${String(row.entryId)} AND title=${String(row.title)} AND body=${String(row.body)} AND slug=${String(row.slug)} AND type=${String(row.type)} AND json(term_ids)=json(${JSON.stringify(row.termIds)}) AND ${row.snapshot===null?sql`snapshot IS NULL`:sql`json(snapshot)=json(${JSON.stringify(row.snapshot)})`} AND editor=${String(row.editor)} AND created_at=${String(row.createdAt)} AND host_session_id IS ${row.hostSessionId===null?null:String(row.hostSessionId)})`)}
  return Object.freeze(items)
}

/** D1 keeps JSON as text, and so does what was read from it before the import. */
function prepareReverseMutation(items:D1BatchItem[],db:ContentImportD1PreparationDb,session:ContentImportSession,raw:ContentSchemaValue,now:string):void{
  const mutation=parseMutation(raw);if(mutation.action==='preserve'||mutation.action==='noop')return;const host=session.staging.hostSessionId
  if(mutation.kind==='revision'){
    const id=uuid(mutation.record.destId,'revision.destId'),before=mutationBefore(mutation.record)
    if(before===null){addChecked(items,db,sql`DELETE FROM content_revisions WHERE id=${id} AND host_session_id=${host}`);return}
    const row=plain(before,'revision.before'),entryId=uuid(row.entryId,'revision.before.entryId'),termIds=JSON.stringify(array(corpusJson(row.termIds,'revision.before.termIds'),'revision.before.termIds',10000)),snapshot=nullableJson(corpusJson(row.snapshot??null,'revision.before.snapshot'))
    addChecked(items,db,sql`UPDATE content_revisions SET entry_id=${entryId},title=${String(row.title)},body=${String(row.body)},slug=${String(row.slug)},type=${String(row.type)},term_ids=${termIds},snapshot=${snapshot},editor=${String(row.editor)},created_at=${String(row.createdAt)},host_session_id=${row.hostSessionId===null||row.hostSessionId===undefined?null:String(row.hostSessionId)} WHERE id=${id} AND host_session_id=${host}`);return
  }
  if(mutation.kind==='entry'){
    const id=uuid(mutation.record.destId,'entry.destId'),after=mutationAfter(mutation.record),afterTerms=array(after.termIds,'entry.after.termIds',10000),before=mutationBefore(mutation.record)
    addChecked(items,db,sql`DELETE FROM content_entry_terms WHERE entry_id=${id}`,afterTerms.length)
    if(before===null){addChecked(items,db,sql`DELETE FROM content_entries WHERE id=${id} AND host_session_id=${host}`);return}
    const row=plain(before,'entry.before'),featured=nullableJson(corpusJson(row.featuredMedia??null,'entry.before.featuredMedia')),previousHost=row.hostSessionId===null||row.hostSessionId===undefined?null:String(row.hostSessionId)
    addChecked(items,db,sql`UPDATE content_entries SET slug=${String(row.slug)},type=${String(row.type)},title=${String(row.title)},body=${String(row.body)},status=${String(row.status)},visibility=${String(row.visibility)},published_at=${row.publishedAt===null?null:String(row.publishedAt)},author=${String(row.author)},created_at=${String(row.createdAt)},updated_at=${String(row.updatedAt)},parent_id=${row.parentId===null?null:String(row.parentId)},menu_order=${Number(row.menuOrder)},template_key=${row.templateKey===null?null:String(row.templateKey)},excerpt=${String(row.excerpt)},featured_media=${featured},comment_status=${String(row.commentStatus)},ping_status=${String(row.pingStatus)},sticky=${boolValue(row.sticky)},format=${row.format===null?null:String(row.format)},deleted_at=${row.deletedAt===null?null:String(row.deletedAt)},last_edited_by=${String(row.lastEditedBy)},type_definition_revision=${Number(row.typeDefinitionRevision)},status_definition_revision=${Number(row.statusDefinitionRevision)},host_session_id=${previousHost} WHERE id=${id} AND host_session_id=${host}`)
    for(const termId of array(mutation.record.beforeTermIds??[],'entry.beforeTermIds',10000))items.push(db.prepare(sql`INSERT INTO content_entry_terms (entry_id,term_id) VALUES (${id},${uuid(termId,'entry.beforeTermId')})`));return
  }
  if(mutation.kind==='term'){
    const id=uuid(mutation.record.destId,'term.destId'),before=mutationBefore(mutation.record)
    if(before===null){addChecked(items,db,sql`DELETE FROM content_terms WHERE id=${id} AND host_session_id=${host}`);return}
    const row=plain(before,'term.before'),previousHost=row.hostSessionId===null||row.hostSessionId===undefined?null:String(row.hostSessionId)
    addChecked(items,db,sql`UPDATE content_terms SET taxonomy=${String(row.taxonomy)},slug=${String(row.slug)},name=${String(row.name)},parent_id=${row.parentId===null?null:String(row.parentId)},depth=${Number(row.depth)},created_at=${String(row.createdAt)},host_session_id=${previousHost} WHERE id=${id} AND host_session_id=${host}`);return
  }
  if(mutation.kind!=='type'&&mutation.kind!=='status')return
  const after=mutationAfter(mutation.record),definitionKey=key(after.key,'definition.key'),beforeBundle=plain(mutation.record.before,'definition.before'),beforeCurrent=beforeBundle.current,table=mutation.kind==='type'?sql.raw('content_type_definitions'):sql.raw('content_status_definitions')
  if(beforeCurrent===null)addChecked(items,db,sql`DELETE FROM ${table} WHERE key=${definitionKey} AND host_session_id=${host}`)
  else {const before=plain(beforeCurrent,'definition.before.current'),previousHost=before.hostSessionId===null||before.hostSessionId===undefined?null:String(before.hostSessionId);addChecked(items,db,sql`UPDATE ${table} SET origin=${String(before.origin)},version=${Number(before.version)},active=${boolValue(before.active)},current_revision=${Number(before.currentRevision)},canonical_hash=${String(before.canonicalHash)},definition=${JSON.stringify(plain(corpusJson(before.definition,'definition.before.definition'),'definition.before.definition'))},shadowed_db_version=${before.shadowedDbVersion===null||before.shadowedDbVersion===undefined?null:Number(before.shadowedDbVersion)},host_session_id=${previousHost},created_at=${String(before.createdAt)},updated_at=${String(before.updatedAt)} WHERE key=${definitionKey} AND ${mutation.action==='shadow'?sql`origin='code' AND shadowed_db_version=${Number(after.version)}`:sql`host_session_id=${host}`}`)}
  const retainedVersions=new Set(array(beforeBundle.versions,'definition.before.versions',1000).map((value)=>Number(plain(value,'definition.before.version').revision))),insertedVersions=array(after.versions,'definition.versions',1000).filter((value)=>!retainedVersions.has(Number(plain(value,'definition.version').revision))).length
  addChecked(items,db,sql`DELETE FROM content_definition_versions WHERE definition_kind=${mutation.kind} AND definition_key=${definitionKey} AND host_session_id=${host}`,insertedVersions)
}

/** Prepare reversal of a published content import for one host-owned atomic D1 batch. */
export async function prepareReversePublishedContentImportD1(db:ContentImportD1PreparationDb,actor:Actor,authorization:ContentImportAuthorization,plan:ContentPublishedReversePlan,command:ContentPublishedReverseCommand):Promise<ContentImportD1TerminalContribution>{
  assertD1Scope(command.scope)
  assertD1Scope(plan.scope)
  await assertReversePlanHash(plan)
  if(command.expectedReversePlanHash!==plan.reversePlanHash||command.expectedPublishedCorpusVersion!==plan.publishedCorpusVersion)fail('conflict','reverse command identity differs from reverse plan')
  const sessionId=boundedString(plan.sessionId,'sessionId',128),operationId=boundedString(command.operationId,'operationId',256),authInput=authorizationInputFromCommand(command)
  const policy=await assertImportAuthorized(db,actor,authorization,'reversePublished',authInput)
  if(policy!==command.expectedAuthorizationPolicyVersion)fail('authorization','import scope is unavailable')
  const commandHash=await canonicalCommandHash('reversePublished',sessionId,actor,{plan,command}),scope=principalScope(actor),receiptEvidence=await readReceiptEvidence(db,operationId),receipt=receiptEvidence?.receipt
  if(receipt&&receiptEvidence){
    if(receipt.kind!=='reversePublished'||receipt.commandHash!==commandHash||receipt.principalScope!==scope||receipt.session.id!==sessionId)fail('conflict','operation id was already used for another import command')
    const persisted=required(await readJournalRow(db,sessionId),'integrity','committed published reverse receipt has no import journal')
    const result=sessionFromRow(persisted);if(JSON.stringify(result)!==JSON.stringify(receipt.session))fail('integrity','committed published reverse receipt and import journal differ')
    const guard=prepareExactReplayGuard(db,operationId,'reversePublished',receiptEvidence,persisted,result)
    return Object.freeze({items:Object.freeze([guard]) as readonly [typeof guard],result})
  }
  const row=required(await readJournalRow(db,sessionId),'authorization','import session is unavailable');const session=sessionFromRow(row)
  if(!sameScope(session.scope,authInput.scope)||!sameAuthority(session.requiredAuthority,authInput.requiredAuthority)||session.authorizationPolicyVersion!==policy)fail('authorization','import session is unavailable')
  if(session.state!=='published')fail('stale-journal','import is not published')
  if(session.planHash!==plan.originalPlanHash||session.manifestHash!==plan.manifestHash||!sameScope(session.scope,plan.scope)||!sameAuthority(session.requiredAuthority,plan.requiredAuthority)||session.authorizationPolicyVersion!==plan.authorizationPolicyVersion)fail('conflict','reverse plan differs from published session')
  if(session.planHash!==command.expectedPlanHash||session.manifestHash!==command.expectedManifestHash)fail('stale-plan','command plan evidence differs from session')
  if(session.journalVersion!==command.expectedJournalVersion||session.nextSection!==command.expectedSection||session.nextOffset!==command.expectedOffset)fail('stale-journal','journal coordinate changed')
  if(session.publishedCorpusVersion!==plan.publishedCorpusVersion)fail('stale-plan','published corpus high-water differs from reverse plan')
  const publishedSnapshot=await readDestinationCorpus(db,session.scope);if(await hashDestinationCorpus(publishedSnapshot)!==plan.publishedCorpusVersion)fail('stale-plan','published corpus changed after reverse planning')
  const ledger=d1Ledger(row,session);if(await beforeImageHash(ledger)!==plan.beforeImageHash)fail('stale-plan','retained before-image ledger changed')
  const changed=statusesChangedBy('reversePublished',ledger);await assertNoneLeftBehind(db,changed,session.scope)
  const restoredSnapshot=predictPrePublishSnapshot(publishedSnapshot,ledger);if(await hashDestinationCorpus(restoredSnapshot)!==session.destinationCorpusVersion)fail('integrity','retained before-images do not restore the original corpus')
  const payload=rowJson(row.payload),storedPayload=JSON.stringify(schemaValue(payload)),reversing:ContentImportSession=Object.freeze({...session,state:'reversing',journalVersion:String(Number(session.journalVersion)+1),nextSection:null,nextOffset:0}),result:ContentImportSession=Object.freeze({...reversing,state:'reversed',journalVersion:String(Number(session.journalVersion)+2)})
  const reversingPayload=JSON.stringify(schemaValue({...payload,session:reversing})),resultPayload=JSON.stringify(schemaValue({...payload,session:result})),pendingPayload=JSON.stringify(schemaValue({kind:'reversePublished',commandHash,principalScope:scope})),committedPayload=JSON.stringify(schemaValue({kind:'reversePublished',commandHash,principalScope:scope,session:result})),now=new Date().toISOString()
  const mutationStatements=ledger.reduce<number>((count,{staged})=>count+staged.mutations.reduce<number>((sum,mutation)=>sum+reverseMutationStatementCount(mutation),0),0)
  assertD1CorpusCountGuardBindBudget(publishedSnapshot)
  assertD1CorpusCountGuardBindBudget(restoredSnapshot)
  const publishedCorpusGuards = planD1CorpusGuards(publishedSnapshot)
  const restoredCorpusGuards = planD1CorpusGuards(restoredSnapshot)
  assertD1StatementBudget('reversePublished', 9 + publishedCorpusGuards.count + mutationStatements + restoredCorpusGuards.count)
  const items:D1BatchItem[]=[]
  addChecked(items,db,sql`INSERT INTO content_lifecycle_journal (id,operation_id,kind,state,payload,created_at,updated_at) VALUES (${crypto.randomUUID()},${operationId},'content:import:reversePublished','pending',${pendingPayload},${now},${now})`)
  items.push(...publishedCorpusGuards.prepare(db))
  items.push(db.prepare(sql`SELECT CASE WHEN EXISTS (SELECT 1 FROM content_import_journal WHERE import_id=${sessionId} AND host_session_id=${session.staging.hostSessionId} AND plan_hash=${session.planHash} AND manifest_hash=${session.manifestHash} AND state='published' AND version=${Number(session.journalVersion)} AND high_water_mark=${plan.publishedCorpusVersion} AND next_section IS NULL AND next_offset=0 AND payload=${storedPayload}) ${d1NoneLeftBehind(changed,session.scope)} THEN 1 ELSE json_extract('not-json','$') END AS ok`))
  addChecked(items,db,sql`UPDATE content_import_journal SET state='reversing',version=version+1,payload=${reversingPayload},updated_at=${now} WHERE import_id=${sessionId} AND host_session_id=${session.staging.hostSessionId} AND plan_hash=${session.planHash} AND manifest_hash=${session.manifestHash} AND state='published' AND version=${Number(session.journalVersion)} AND high_water_mark=${plan.publishedCorpusVersion} AND next_section IS NULL AND next_offset=0 AND payload=${storedPayload}`)
  for(const {staged} of [...ledger].reverse())for(const mutation of [...staged.mutations].reverse())prepareReverseMutation(items,db,session,mutation,now)
  items.push(...restoredCorpusGuards.prepare(db))
  addChecked(items,db,sql`UPDATE content_import_journal SET state='reversed',version=version+1,payload=${resultPayload},updated_at=${now} WHERE import_id=${sessionId} AND state='reversing' AND version=${Number(session.journalVersion)+1} AND high_water_mark=${plan.publishedCorpusVersion} AND payload=${reversingPayload}`)
  addChecked(items,db,sql`UPDATE content_lifecycle_journal SET state='committed',payload=${committedPayload},updated_at=${now} WHERE operation_id=${operationId} AND kind='content:import:reversePublished' AND state='pending' AND payload=${pendingPayload}`)
  return Object.freeze({items:Object.freeze(items) as unknown as unknown as readonly [D1BatchItem,...D1BatchItem[]],result,affectedCounts:plan.affectedCounts})
}

export async function reversePublishedContentImport(tx:ContentTransaction,actor:Actor,journal:ContentImportJournal,authorization:ContentImportAuthorization,onChange:OnContentImportChange|undefined,plan:ContentPublishedReversePlan,command:ContentPublishedReverseCommand):Promise<ContentImportSession>{
  assertActiveContentTransaction(tx);await assertReversePlanHash(plan);if(command.expectedReversePlanHash!==plan.reversePlanHash||command.expectedPublishedCorpusVersion!==plan.publishedCorpusVersion)fail('conflict','reverse command identity differs from reverse plan');const commandHash=await canonicalCommandHash('reversePublished',plan.sessionId,actor,{plan,command}),claim=await journal.claimCommand(tx,plan.sessionId,actor,'reversePublished',command,commandHash,authorization)
  if(claim.kind==='conflict')throw new ContentImportError('conflict','operation id was already used for another import command');if(claim.kind==='replay')return claim.session
  const session=claim.session;if(!session)throw new ContentImportError('integrity','reverse claim did not return session');if(session.state!=='published')fail('stale-journal','import is not published');if(session.planHash!==plan.originalPlanHash||session.manifestHash!==plan.manifestHash||!sameScope(session.scope,plan.scope)||!sameAuthority(session.requiredAuthority,plan.requiredAuthority)||session.authorizationPolicyVersion!==plan.authorizationPolicyVersion)fail('conflict','reverse plan differs from published session')
  await lockContentDefinitions(tx,'type');await lockContentDefinitions(tx,'status')
  if(await destinationCorpusVersion(tx,session.scope)!==plan.publishedCorpusVersion)fail('stale-plan','published corpus changed after reverse planning');const ledger=await readValidatedLedger(tx,journal,session);if(await beforeImageHash(ledger)!==plan.beforeImageHash)fail('stale-plan','retained before-image ledger changed')
  await assertNoneLeftBehind(tx,statusesChangedBy('reversePublished',ledger),session.scope)
  await journal.transition(session.id,'published','reversing',tx)
  for(const {staged} of [...ledger].reverse())for(const mutation of [...staged.mutations].reverse())await restoreStagedMutation(tx,session,mutation)
  if(await destinationCorpusVersion(tx,session.scope)!==session.destinationCorpusVersion)fail('integrity','published reverse did not restore original corpus')
  const result:ContentImportSession=Object.freeze({...session,state:'reversed',nextSection:null,nextOffset:0}),event=lifecycleEvent('reversed',command.operationId,result,actor,plan.affectedCounts);await saveAlong(tx,onChange?.(event));await journal.completeCommand(tx,session.id,'reversePublished',command,commandHash,result);return result
}
