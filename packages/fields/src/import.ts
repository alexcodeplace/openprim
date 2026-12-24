import { can } from '@openprim/util/actor'
import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import { parseTransferRevisionSourceVersion } from './transfer-revision.js'
import { d1AssertPreviousChanges, type D1BatchItem, type D1PreparedContribution } from '@openprim/db/d1'
import {
  canonicalFieldGroupHash,
  parseFieldGroupDefinition,
  type AnyFieldDefinition,
  type FieldGroup,
  type FieldPath,
  type FieldStorageValue,
  type FieldsTransaction,
} from './schema.js'
import {
  FIELD_DEFINITION_LIMITS,
  requireAuthorizedFieldsContext,
  type FieldsContext,
  type FieldTypeRegistry,
  type ResolvedAnyFieldDefinition,
} from './types.js'
import type { EntityRef, RecordRef } from './model.js'
import type { EntityFieldValueMap, OptionsPageDefinition, FieldsReader } from './options.js'
import { __optionsLifecycleInternals } from './options.js'
import type { BlockDocument, BlockNode, FieldBlockDefinition, FieldBlockDefinitionVersion, ResolvedFieldBlockRegistry } from './blocks.js'
import { STORED_BLOCK_POLICY, __fieldBlockLifecycleInternals, createReusableBlockResolver, parseBlockDocument, resolveFieldBlocks, serializeBlockDocument, validateBlockDocument, withImportedVersions } from './blocks.js'
import { encodeFieldValueNodes, type MediaFieldRef, type TermFieldRef } from './values.js'
import { authorizeImportedDefinitions, authorizeReversedDefinitions } from './import-rights.js'
import { anyReadOnly, readOnlyFieldsChanged, type ReplacedRecord } from './import-read-only.js'
import { findUseOutside, type VersionName } from './import-undo.js'
import { byBytes, bytesOf, D1_JSON_BYTES, D1_ROW_BYTES, D1_STATEMENTS } from './d1-size.js'
import { inTurn, mustHold } from './one-write.js'
import { cloneSourceKey, createPortableCloneProjector, portableClonePins } from './portable-clones.js'
import { cleanRichText } from './rich-text.js'
import {
  FieldsLifecycleError,
  assertActiveFieldsTransaction,
  assertDefinitionMigration,
  assertFieldsAuthorized,
  assertReceiptReplay,
  fieldsRequestHash,
  principalScope,
  readFieldsReceipt,
  writeFieldsReceipt,
  type CodeFieldsRegistrySnapshot,
} from './definition-lifecycle.js'

const IMPORT_SESSION_UUID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
function importSessionId(value:unknown):string{const id=boundedString(value,'staging.hostSessionId',128);if(!IMPORT_SESSION_UUID_RE.test(id))fail('validation','staging.hostSessionId must be a UUID');return id}

export interface FieldsRevisionExport {
  readonly sourceRevisionKey: string
  readonly sourceRef: EntityRef
  readonly parentRevisionKey: string
  readonly definitionVersions: Readonly<Record<string, number>>
  readonly values: EntityFieldValueMap
  readonly blockDocument?: BlockDocument
  readonly createdAt: string
  readonly createdBySourceId: string
  readonly sourceVersion: number | string
}
export interface FieldDefinitionVersionExport {
  readonly groupKey: string
  readonly revision: number
  readonly canonicalHash: string
  readonly definition: FieldGroup
  readonly createdAt: string
  readonly origin: 'code' | 'db' | 'import'
}
export interface FieldBlockDefinitionVersionExport extends Omit<FieldBlockDefinitionVersion, 'createdAt'> { readonly createdAt: string }
export interface FieldsExportManifest {
  readonly version: 1
  readonly definitions: {
    readonly groups: readonly FieldGroup[]
    readonly versions: readonly FieldDefinitionVersionExport[]
    readonly optionsPages: readonly OptionsPageDefinition[]
    readonly blocks: readonly FieldBlockDefinition[]
    readonly blockVersions: readonly FieldBlockDefinitionVersionExport[]
  }
  readonly entities?: readonly { readonly sourceRef: EntityRef; readonly values: EntityFieldValueMap; readonly definitionVersions: Readonly<Record<string, number>> }[]
  readonly revisions?: readonly FieldsRevisionExport[]
  readonly options?: readonly { readonly pageKey: string; readonly values: EntityFieldValueMap; readonly definitionVersions: Readonly<Record<string, number>>; readonly revision: number }[]
  readonly blockDocuments?: readonly { readonly sourceRef: EntityRef; readonly document: BlockDocument; readonly version: string; readonly definitionVersions: Readonly<Record<string, number>> }[]
  readonly omissions: readonly { readonly sourceRef: EntityRef; readonly fieldPath: FieldPath; readonly reason: 'sensitive' | 'unauthorized' }[]
}
export interface FieldsImportLimits { readonly maxBytes: number; readonly maxDefinitions: number; readonly maxEntities: number; readonly maxRevisions: number; readonly maxBlockNodes: number; readonly maxDepth: number }
export interface FieldsImportConflict { readonly section: 'definitions' | 'entities' | 'revisions' | 'options' | 'blockDocuments'; readonly sourceKey: string; readonly kind: 'exists' | 'missingDependency' | 'incompatibleVersion' | 'unauthorized' }
export type FieldsImportConflictPolicy = 'reject' | 'preserveDestination' | 'replaceMapped'
export interface FieldsImportRemappers {
  entity(ref: EntityRef): Promise<EntityRef | null>
  parentRevision?(id: string, sourceRef: EntityRef): Promise<string | null>
  user(id: string): Promise<string | null>
  media(ref: MediaFieldRef): Promise<MediaFieldRef | null>
  term(ref: TermFieldRef): Promise<TermFieldRef | null>
  reusableBlock(id: string): Promise<string | null>
}
export interface ParsedFieldsImport { readonly manifestHash: string; readonly registryVersion: string; readonly manifest: FieldsExportManifest }
export interface FieldsImportScope { readonly tenantKey: string; readonly entityTypes: readonly string[] }
export interface FieldsImportRequiredAuthority { readonly entityType: string; readonly branches: readonly ('manageDefinitions' | 'migrateDefinitions' | 'read' | 'write')[] }
export interface FieldsImportPlan {
  readonly planId: string
  readonly manifestHash: string
  readonly registryVersion: string
  readonly codeRegistryVersion: string
  readonly codeRegistryHash: string
  readonly valueCorpusVersion: string
  readonly authorizationPolicyVersion: string
  readonly scope: FieldsImportScope
  readonly requiredAuthority: readonly FieldsImportRequiredAuthority[]
  readonly mappings: Readonly<Record<string, string>>
  readonly counts: Readonly<Record<'definitions' | 'entities' | 'revisions' | 'options' | 'blockDocuments', number>>
  readonly conflicts: readonly FieldsImportConflict[]
  readonly omissions: FieldsExportManifest['omissions']
  /** Immutable normalized bytes required by start/resume; never contains executable code. */
  readonly manifest: FieldsExportManifest
  readonly policy: FieldsImportConflictPolicy
}
export interface FieldsImportStaging { readonly hostSessionId: string; readonly visibility: 'hiddenUntilPublish' }
/** Read-and-prepare capability for native D1 import planning. It cannot submit a batch. */
export interface FieldsImportD1PreparationDb extends FieldsReader { prepare<Row=unknown>(query:SQLWrapper):D1BatchItem<Row> }
export type FieldsImportSection = 'definitions' | 'optionsPages' | 'blocks' | 'entities' | 'revisions' | 'options' | 'blockDocuments'
export interface FieldsImportJournal {
  readonly importId: string
  readonly version: string
  readonly planId: string
  readonly manifestHash: string
  readonly codeRegistryVersion: string
  readonly codeRegistryHash: string
  readonly staging: FieldsImportStaging
  readonly scope: FieldsImportScope
  readonly authorizationPolicyVersion: string
  readonly state: 'planned' | 'applying' | 'staged' | 'published' | 'rollingBack' | 'rolledBack' | 'reversing' | 'reversed' | 'failed'
  readonly nextSection: FieldsImportSection | null
  readonly nextOffset: number
}
export interface FieldsImportCommand {
  readonly operationId: string
  readonly expectedPlanId: string
  readonly expectedManifestHash: string
  readonly scope: FieldsImportScope
  readonly expectedJournalVersion: string | null
  readonly expectedSection: FieldsImportJournal['nextSection']
  readonly expectedOffset: number | null
}
export interface FieldsPublishedReversePlan {
  readonly reversePlanId: string
  readonly importId: string
  readonly originalPlanId: string
  readonly manifestHash: string
  readonly publishedValueCorpusVersion: string
  readonly beforeImageHash: string
  readonly counts: FieldsImportPlan['counts']
  readonly scope: FieldsImportScope
  readonly requiredAuthority: readonly FieldsImportRequiredAuthority[]
  readonly authorizationPolicyVersion: string
}
export interface FieldsPublishedReverseCommand extends FieldsImportCommand { readonly expectedReversePlanId: string; readonly expectedPublishedValueCorpusVersion: string }
export interface FieldsImportEvent { readonly kind: 'started'|'batchStaged'|'published'|'rolledBack'|'reversed'; readonly operationId: string; readonly importId: string; readonly userId: string; readonly planId: string; readonly manifestHash: string; readonly state: FieldsImportJournal['state']; readonly version: string; readonly nextSection: FieldsImportSection|null; readonly nextOffset: number; readonly counts: FieldsImportPlan['counts'] }
/** Hears of every step of an import. The queries it returns are saved together with it, or not at all. */
export type OnFieldsImportChange = (event: FieldsImportEvent) => readonly SQLWrapper[]

export type FieldsImportErrorCode = 'validation'|'limit'|'access-denied'|'stale-plan'|'stale-journal'|'operation-conflict'|'integrity'|'not-found'
const FOR_VISITORS: Partial<Record<FieldsImportErrorCode,{code:string;status:number}>> = {validation:{code:'FIELDS_IMPORT_INVALID',status:422},limit:{code:'FIELDS_IMPORT_TOO_BIG',status:413},'access-denied':{code:'FIELDS_FORBIDDEN',status:403},'not-found':{code:'FIELDS_NOT_FOUND',status:404},'stale-plan':{code:'FIELDS_CHANGED',status:409},'stale-journal':{code:'FIELDS_CHANGED',status:409},'operation-conflict':{code:'FIELDS_OPERATION_REUSED',status:409}}
export class FieldsImportError extends Error { get publicError(){return FOR_VISITORS[this.code]??null}; override readonly name='FieldsImportError'; constructor(readonly code:FieldsImportErrorCode,message:string,readonly field?:string){super(message)} }
export function isFieldsImportError(error:unknown):error is FieldsImportError{return error instanceof FieldsImportError}

/** Rows of the staging table with the file itself. */
const FILE_SECTION = 'file'
const SECTIONS: readonly FieldsImportSection[] = Object.freeze(['definitions','optionsPages','blocks','entities','revisions','options','blockDocuments'])
/** D1 takes 100 values per statement, and some queries name the types three times. */
const MAX_IMPORT_SCOPE_ENTITY_TYPES = 24
const d1ImportEncoder = new TextEncoder()
const DEFAULT_IMPORT_LIMITS: FieldsImportLimits = Object.freeze({ maxBytes: 8*1024*1024, maxDefinitions: 2000, maxEntities: 10000, maxRevisions: 20000, maxBlockNodes: 20000, maxDepth: 24 })
function boundedD1Contribution<Result>(items:readonly [D1BatchItem,...D1BatchItem[]],result:Result):D1PreparedContribution<Result>{if(items.length>D1_STATEMENTS)fail('limit',`D1 import contribution exceeds ${D1_STATEMENTS} statements`,'contribution.items');return Object.freeze({items,result})}

function fail(code: FieldsImportErrorCode|'stale-version', detail: string, field?: string): never { throw new FieldsImportError(code==='stale-version'?'stale-plan':code,detail,field) }
function isImportUniqueViolation(error:unknown):boolean{let current:unknown=error;while(current){const code=(current as {code?:unknown}).code,message=current instanceof Error?current.message:String(current);if(code==='23505'||/unique constraint|duplicate key|fields_import_journal_session_uq/i.test(message))return true;current=current instanceof Error?(current as Error&{cause?:unknown}).cause:undefined}return false}
function plain(value: unknown, field: string): Record<string,unknown> { if(typeof value!=='object'||value===null||Array.isArray(value)||Object.getPrototypeOf(value)!==Object.prototype) fail('validation',`${field} must be a plain object`); return value as Record<string,unknown> }
function boundedString(value:unknown,field:string,max=4096):string{if(typeof value!=='string'||value.length===0||value.length>max)fail('validation',`${field} must be a bounded non-empty string`);return value}
function positive(value:unknown,field:string):number{const n=Number(value);if(!Number.isSafeInteger(n)||n<1)fail('validation',`${field} must be a positive safe integer`);return n}
function revisionSourceVersion(value: unknown, field: string): number | string {
  return parseTransferRevisionSourceVersion(value) ?? fail('validation', `${field} must be a content hash or a positive safe integer`)
}
function bool(value:unknown,field:string):boolean{if(typeof value!=='boolean')fail('validation',`${field} must be boolean`);return value}
function array(value:unknown,field:string,max:number):readonly unknown[]{if(!Array.isArray(value)||value.length>max)fail('validation',`${field} must be a bounded array`);return value}
function jsonStorage(value:unknown,field='value',depth=0,budget={nodes:0,bytes:0}):FieldStorageValue{
  // A policy can allow 128 blocks in each other, and each one takes two levels.
  if(depth>300||++budget.nodes>2_000_000)fail('validation',`${field} exceeds structural bounds`)
  if(value===null||typeof value==='boolean')return value
  if(typeof value==='number'){if(!Number.isFinite(value))fail('validation',`${field} contains non-finite number`);budget.bytes+=8;return value}
  if(typeof value==='string'){budget.bytes+=new TextEncoder().encode(value).byteLength;if(budget.bytes>16*1024*1024)fail('validation',`${field} exceeds byte bounds`);return value}
  if(Array.isArray(value))return Object.freeze(value.map((item,index)=>jsonStorage(item,`${field}.${index}`,depth+1,budget)))
  const source=plain(value,field),out:Record<string,FieldStorageValue>={}
  for(const key of Object.keys(source).sort()){if(key==='__proto__'||key==='constructor'||key==='prototype')fail('validation',`${field} contains forbidden key`);out[key]=jsonStorage(source[key],`${field}.${key}`,depth+1,budget)}
  return Object.freeze(out)
}
function preflight(value:unknown,limits:FieldsImportLimits,depth=0,budget={nodes:0}):void{
  if(depth>limits.maxDepth)fail('validation','manifest exceeds maximum depth')
  if(value===null||['string','number','boolean'].includes(typeof value))return
  if(typeof value!=='object'||value===null)fail('validation','manifest contains unsupported value')
  if(++budget.nodes>Math.max(1000,limits.maxDefinitions*20+limits.maxEntities*20+limits.maxRevisions*10+limits.maxBlockNodes*10))fail('validation','manifest exceeds node budget')
  if(Array.isArray(value)){for(const child of value)preflight(child,limits,depth+1,budget);return}
  if(Object.getPrototypeOf(value)!==Object.prototype)fail('validation','manifest must contain plain JSON objects')
  for(const [key,child] of Object.entries(value as Record<string,unknown>)){if(key==='__proto__'||key==='constructor'||key==='prototype')fail('validation','manifest contains forbidden key');preflight(child,limits,depth+1,budget)}
}
function ref(value:unknown,field:string):EntityRef{const row=plain(value,field);return Object.freeze({entityType:boundedString(row.entityType,`${field}.entityType`,256),entityId:boundedString(row.entityId,`${field}.entityId`,512)})}
/** Stored entity field values are {entityType,id}; remappers take and return EntityRef. */
function entityValueRef(value:unknown,field:string):EntityRef{const row=plain(value,field);return Object.freeze({entityType:boundedString(row.entityType,`${field}.entityType`,256),entityId:boundedString(row.id,`${field}.id`,512)})}
function entityValue(source:unknown,mapped:EntityRef):Readonly<Record<string,unknown>>{return Object.freeze({...plain(source,'entity value'),entityType:mapped.entityType,id:mapped.entityId})}
function revisionsMap(value:unknown,field:string):Readonly<Record<string,number>>{const row=plain(value,field),out:Record<string,number>={};for(const [key,v] of Object.entries(row))out[boundedString(key,field,256)]=positive(v,`${field}.${key}`);return Object.freeze(out)}
function fieldPath(value:unknown,field:string):FieldPath{const parts=array(value,field,64);if(parts.length===0)fail('validation',`${field} must not be empty`);return Object.freeze(parts.map((item,index)=>typeof item==='number'&&Number.isSafeInteger(item)&&item>=0?item:boundedString(item,`${field}.${index}`,256)))}
function dateString(value:unknown,field:string):string{const raw=boundedString(value,field,128),date=new Date(raw);if(Number.isNaN(date.getTime()))fail('validation',`${field} must be an ISO timestamp`);return date.toISOString()}

function sanitizeCustomChildren(value:unknown,registry:FieldTypeRegistry):unknown{
  const row=plain(value,'field'),type=boundedString(row.type,'field.type',256),copy:Record<string,unknown>={...row}
  if(!registry.has(type))fail('validation',`unregistered field type ${type}`,'field.type')
  const settings=typeof row.settings==='object'&&row.settings!==null&&!Array.isArray(row.settings)?{...(row.settings as Record<string,unknown>)}:row.settings
  if(type==='group'||type==='repeater'){
    const s=plain(settings,'field.settings');copy.settings={...s,fields:array(s.fields,'field.settings.fields',1000).map((child)=>sanitizeCustomChildren(child,registry))}
  }else if(type==='flexible'){
    const s=plain(settings,'field.settings');copy.settings={...s,layouts:array(s.layouts,'field.settings.layouts',1000).map((layout)=>{const l=plain(layout,'layout');return {...l,fields:array(l.fields,'layout.fields',1000).map((child)=>sanitizeCustomChildren(child,registry))}})}
  }
  if(!registry.builtInTypes.has(type as never)) return {...copy,type:'text',settings:{}}
  return copy
}
function validateFieldTree(value:unknown,registry:FieldTypeRegistry,depth=0):ResolvedAnyFieldDefinition{
  if(depth>12)fail('validation','field definition nesting exceeds maximum depth')
  const raw=plain(value,'field'),type=boundedString(raw.type,'field.type',256),descriptor=registry.resolve(type)
  if(!descriptor)fail('validation',`unregistered field type ${type}`,'field.type')
  const parsed=descriptor.parseDefinition(registry.builtInTypes.has(type as never)?sanitizeCustomChildren(raw,registry):raw,FIELD_DEFINITION_LIMITS)
  if(parsed.type!==type)fail('validation','field descriptor changed type identity')
  const settings=raw.settings
  if(type==='group'||type==='repeater')for(const child of array(plain(settings,'field.settings').fields,'field.settings.fields',1000))validateFieldTree(child,registry,depth+1)
  if(type==='flexible')for(const layout of array(plain(settings,'field.settings').layouts,'field.settings.layouts',1000))for(const child of array(plain(layout,'layout').fields,'layout.fields',1000))validateFieldTree(child,registry,depth+1)
  if(!registry.builtInTypes.has(type as never)) registry.parseDefinition(raw,FIELD_DEFINITION_LIMITS)
  return Object.freeze({...raw}) as unknown as ResolvedAnyFieldDefinition
}
function parseImportGroup(value:unknown,registry:FieldTypeRegistry):FieldGroup{
  const raw=plain(value,'group'),fields=array(raw.fields,'group.fields',1000)
  for(const field of fields)validateFieldTree(field,registry)
  const sanitized={...raw,fields:fields.map((field)=>sanitizeCustomChildren(field,registry))}
  const validated=parseFieldGroupDefinition(sanitized)
  return Object.freeze({...validated,fields:Object.freeze(fields.map((field)=>Object.freeze({...plain(field,'field')})))}) as unknown as FieldGroup
}
function fieldHasPassword(field:AnyFieldDefinition):boolean{if(field.type==='password')return true;if(field.type==='group'||field.type==='repeater')return (field.settings as {fields:readonly AnyFieldDefinition[]}).fields.some(fieldHasPassword);if(field.type==='flexible')return (field.settings as {layouts:readonly {fields:readonly AnyFieldDefinition[]}[]}).layouts.some((layout)=>layout.fields.some(fieldHasPassword));return false}
function assertNoPasswordValue(group:FieldGroup,value:unknown,field:string):void{
  const map=plain(value,field)
  const walk=(definitions:readonly AnyFieldDefinition[],source:Record<string,unknown>,path:string)=>{for(const definition of definitions){if(definition.type==='password'&&Object.prototype.hasOwnProperty.call(source,definition.key))fail('validation',`imported password value is forbidden at ${path}.${definition.key}`);const child=source[definition.key];if(child===undefined)continue;if(definition.type==='group'&&typeof child==='object'&&child!==null&&!Array.isArray(child))walk((definition.settings as {fields:readonly AnyFieldDefinition[]}).fields,child as Record<string,unknown>,`${path}.${definition.key}`);if(definition.type==='repeater'&&Array.isArray(child))for(const [index,row] of child.entries()){const r=plain(row,`${path}.${definition.key}.${index}`);if(r.values&&typeof r.values==='object')walk((definition.settings as {fields:readonly AnyFieldDefinition[]}).fields,r.values as Record<string,unknown>,`${path}.${definition.key}.${index}`)}if(definition.type==='flexible'&&Array.isArray(child))for(const [index,row] of child.entries()){const r=plain(row,`${path}.${definition.key}.${index}`),layout=(definition.settings as {layouts:readonly {key:string;fields:readonly AnyFieldDefinition[]}[]}).layouts.find((item)=>item.key===r.layoutKey);if(layout&&r.values&&typeof r.values==='object')walk(layout.fields,r.values as Record<string,unknown>,`${path}.${definition.key}.${index}`)}}}
  walk(group.fields,map,field)
}

function entityValues(value:unknown,field:string,groups:ReadonlyMap<string,FieldGroup>):EntityFieldValueMap{
  const source=plain(value,field),out:Record<string,Readonly<Record<string,unknown>>>={}
  for(const [groupKey,raw] of Object.entries(source)){
    const group=groups.get(groupKey);if(!group)fail('validation',`${field} references unknown group ${groupKey}`)
    assertNoPasswordValue(group,raw,`${field}.${groupKey}`)
    out[groupKey]=Object.freeze({...plain(raw,`${field}.${groupKey}`)})
  }
  return Object.freeze(out)
}
function countBlockNodes(document:BlockDocument):number{let count=0;const walk=(nodes:BlockDocument['roots'])=>{for(const node of nodes){count++;if(node.kind==='inline'&&node.children)walk(node.children)}};walk(document.roots);return count}
/** The app checked the document with its own policy when it was saved, so this takes all that a policy can allow. */
function blockDocument(value:unknown,field:string,maxNodes=STORED_BLOCK_POLICY.maxNodes):BlockDocument{
  const document=parseBlockDocument(JSON.stringify(jsonStorage(value,field)),STORED_BLOCK_POLICY)
  if(countBlockNodes(document)>maxNodes)fail('validation',`${field} exceeds block node limit`)
  return document
}
function sourceKey(refValue:EntityRef):string{return `${refValue.entityType}:${refValue.entityId}`}

export async function parseFieldsImport(input:Uint8Array,limitsInput:FieldsImportLimits,registry:FieldTypeRegistry):Promise<ParsedFieldsImport>{
  const limits={...DEFAULT_IMPORT_LIMITS,...limitsInput}
  for(const [name,value] of Object.entries(limits))if(!Number.isSafeInteger(value)||value<1)fail('validation',`limits.${name} must be a positive safe integer`)
  if(input.byteLength>limits.maxBytes)fail('validation','import exceeds maximum byte size')
  let text:string
  try{text=new TextDecoder('utf-8',{fatal:true}).decode(input)}catch{fail('validation','import is not valid UTF-8')}
  let raw:unknown
  try{raw=JSON.parse(text) as unknown}catch{fail('validation','import is not valid JSON')}
  preflight(raw,limits)
  const root=plain(raw,'manifest')
  if(root.version!==1)fail('validation','manifest.version must be 1')
  const definitions=plain(root.definitions,'manifest.definitions')
  const groupRows=array(definitions.groups,'manifest.definitions.groups',limits.maxDefinitions)
  const groups:FieldGroup[]=[],groupByKey=new Map<string,FieldGroup>()
  for(const item of groupRows){const group=parseImportGroup(item,registry);if(groupByKey.has(group.key))fail('validation',`duplicate group key ${group.key}`);groupByKey.set(group.key,group);groups.push(group)}
  const versionRows=array(definitions.versions,'manifest.definitions.versions',limits.maxDefinitions)
  const versions:FieldDefinitionVersionExport[]=[],versionIds=new Set<string>()
  for(const [index,item] of versionRows.entries()){
    const row=plain(item,`definitions.versions.${index}`),definition=parseImportGroup(row.definition,registry),groupKey=boundedString(row.groupKey,`definitions.versions.${index}.groupKey`,128),revision=positive(row.revision,`definitions.versions.${index}.revision`),canonicalHash=boundedString(row.canonicalHash,`definitions.versions.${index}.canonicalHash`,128),origin=row.origin
    if(definition.key!==groupKey||!['code','db','import'].includes(String(origin)))fail('validation','definition version identity is invalid')
    const actualHash=await canonicalFieldGroupHash(definition);if(actualHash!==canonicalHash)fail('validation',`definition version hash mismatch for ${groupKey}@${revision}`)
    const id=`${groupKey}@${revision}`;if(versionIds.has(id))fail('validation',`duplicate definition version ${id}`);versionIds.add(id)
    versions.push(Object.freeze({groupKey,revision,canonicalHash,definition,createdAt:dateString(row.createdAt,`definitions.versions.${index}.createdAt`),origin:origin as FieldDefinitionVersionExport['origin']}))
  }
  for(const group of groups){const candidates=versions.filter((version)=>version.groupKey===group.key);if(candidates.length===0)fail('validation',`group ${group.key} has no immutable definition version`);const currentHash=await canonicalFieldGroupHash(group);if(!candidates.some((version)=>version.canonicalHash===currentHash))fail('validation',`group ${group.key} current bytes are absent from immutable versions`)}

  const projectClones = createPortableCloneProjector(versions)
  for (const version of versions) projectClones(version.definition)

  const optionRows=array(definitions.optionsPages,'manifest.definitions.optionsPages',limits.maxDefinitions)
  const optionsPages:OptionsPageDefinition[]=[],optionKeys=new Set<string>()
  for(const item of optionRows){const page=__optionsLifecycleInternals.normalizeOptionsPage(item as never);if(optionKeys.has(page.key))fail('validation',`duplicate options page ${page.key}`);optionKeys.add(page.key);optionsPages.push(page)}
  for(const page of optionsPages)if(page.parentKey&&!optionKeys.has(page.parentKey))fail('validation',`options page ${page.key} references missing parent ${page.parentKey}`)

  const blockRows=array(definitions.blocks,'manifest.definitions.blocks',limits.maxDefinitions)
  const blocks:FieldBlockDefinition[]=[],blockKeys=new Set<string>()
  for(const item of blockRows){const block=__fieldBlockLifecycleInternals.normalizeDefinition(item as never);if(blockKeys.has(block.key))fail('validation',`duplicate block ${block.key}`);for(const groupKey of block.fieldGroupKeys)if(!groupByKey.has(groupKey))fail('validation',`block ${block.key} references missing group ${groupKey}`);blockKeys.add(block.key);blocks.push(block)}
  const blockVersionRows=array(definitions.blockVersions,'manifest.definitions.blockVersions',limits.maxDefinitions)
  const blockVersions:FieldBlockDefinitionVersionExport[]=[],blockVersionIds=new Set<string>()
  for(const [index,item] of blockVersionRows.entries()){
    const row=plain(item,`definitions.blockVersions.${index}`),definition=__fieldBlockLifecycleInternals.normalizeDefinition(row.definition as never),blockKey=boundedString(row.blockKey,`definitions.blockVersions.${index}.blockKey`,128),revision=positive(row.revision,`definitions.blockVersions.${index}.revision`),canonicalHash=boundedString(row.canonicalHash,`definitions.blockVersions.${index}.canonicalHash`,128),origin=row.origin
    if(definition.key!==blockKey||!['code','db','import'].includes(String(origin)))fail('validation','block definition version identity is invalid')
    if(await fieldsRequestHash(definition)!==canonicalHash)fail('validation',`block definition version hash mismatch for ${blockKey}@${revision}`)
    const id=`${blockKey}@${revision}`;if(blockVersionIds.has(id))fail('validation',`duplicate block definition version ${id}`);blockVersionIds.add(id)
    blockVersions.push(Object.freeze({blockKey,revision,canonicalHash,definition,createdAt:dateString(row.createdAt,`definitions.blockVersions.${index}.createdAt`),origin:origin as FieldBlockDefinitionVersionExport['origin']}))
  }
  for(const block of blocks){const candidates=blockVersions.filter((version)=>version.blockKey===block.key);if(candidates.length===0)fail('validation',`block ${block.key} has no immutable definition version`);const currentHash=await fieldsRequestHash(block);if(!candidates.some((version)=>version.canonicalHash===currentHash))fail('validation',`block ${block.key} current bytes are absent from immutable versions`)}

  const entityRows=array(root.entities??[],'manifest.entities',limits.maxEntities),entities:NonNullable<FieldsExportManifest['entities']>[number][]=[],entityKeys=new Set<string>()
  for(const [index,item] of entityRows.entries()){
    const row=plain(item,`entities.${index}`),sourceRef=ref(row.sourceRef,`entities.${index}.sourceRef`),definitionVersions=revisionsMap(row.definitionVersions,`entities.${index}.definitionVersions`),pinned=new Map<string,FieldGroup>()
    for(const [groupKey,revision] of Object.entries(definitionVersions)){const version=versions.find((candidate)=>candidate.groupKey===groupKey&&candidate.revision===revision);if(!version)fail('validation',`entity references missing definition ${groupKey}@${revision}`);pinned.set(groupKey,projectClones(version.definition))}
    const key=sourceKey(sourceRef);if(entityKeys.has(key))fail('validation',`duplicate entity ${key}`);entityKeys.add(key)
    entities.push(Object.freeze({sourceRef,values:entityValues(row.values,`entities.${index}.values`,pinned),definitionVersions}))
  }

  const revisionRows=array(root.revisions??[],'manifest.revisions',limits.maxRevisions),revisions:FieldsRevisionExport[]=[],revisionKeys=new Set<string>()
  for(const [index,item] of revisionRows.entries()){
    const row=plain(item,`revisions.${index}`),sourceRevisionKey=boundedString(row.sourceRevisionKey,`revisions.${index}.sourceRevisionKey`,512),sourceRef=ref(row.sourceRef,`revisions.${index}.sourceRef`),definitionVersions=revisionsMap(row.definitionVersions,`revisions.${index}.definitionVersions`),pinned=new Map<string,FieldGroup>()
    if(revisionKeys.has(sourceRevisionKey))fail('validation',`duplicate revision ${sourceRevisionKey}`);revisionKeys.add(sourceRevisionKey)
    for(const [groupKey,revision] of Object.entries(definitionVersions)){const version=versions.find((candidate)=>candidate.groupKey===groupKey&&candidate.revision===revision);if(!version)fail('validation',`revision references missing definition ${groupKey}@${revision}`);pinned.set(groupKey,projectClones(version.definition))}
    const block= row.blockDocument===undefined?undefined:blockDocument(row.blockDocument,`revisions.${index}.blockDocument`,limits.maxBlockNodes)
    revisions.push(Object.freeze({sourceRevisionKey,sourceRef,parentRevisionKey:boundedString(row.parentRevisionKey,`revisions.${index}.parentRevisionKey`,512),definitionVersions,values:entityValues(row.values,`revisions.${index}.values`,pinned),...(block?{blockDocument:block}:{}),createdAt:dateString(row.createdAt,`revisions.${index}.createdAt`),createdBySourceId:boundedString(row.createdBySourceId,`revisions.${index}.createdBySourceId`,512),sourceVersion:revisionSourceVersion(row.sourceVersion,`revisions.${index}.sourceVersion`)}))
  }

  const optionsRows=array(root.options??[],'manifest.options',limits.maxEntities),options:NonNullable<FieldsExportManifest['options']>[number][]=[],optionValueKeys=new Set<string>()
  for(const [index,item] of optionsRows.entries()){
    const row=plain(item,`options.${index}`),pageKey=boundedString(row.pageKey,`options.${index}.pageKey`,128),definitionVersions=revisionsMap(row.definitionVersions,`options.${index}.definitionVersions`),pinned=new Map<string,FieldGroup>()
    if(optionValueKeys.has(pageKey)||!optionKeys.has(pageKey))fail('validation',`invalid or duplicate options values page ${pageKey}`);optionValueKeys.add(pageKey)
    for(const [groupKey,revision] of Object.entries(definitionVersions)){const version=versions.find((candidate)=>candidate.groupKey===groupKey&&candidate.revision===revision);if(!version)fail('validation',`options values reference missing definition ${groupKey}@${revision}`);pinned.set(groupKey,projectClones(version.definition))}
    options.push(Object.freeze({pageKey,values:entityValues(row.values,`options.${index}.values`,pinned),definitionVersions,revision:positive(row.revision,`options.${index}.revision`)}))
  }

  const blockDocumentRows=array(root.blockDocuments??[],'manifest.blockDocuments',limits.maxEntities),blockDocuments:NonNullable<FieldsExportManifest['blockDocuments']>[number][]=[],blockDocumentKeys=new Set<string>(),blockBudget={nodes:0}
  for(const [index,item] of blockDocumentRows.entries()){
    const row=plain(item,`blockDocuments.${index}`),sourceRef=ref(row.sourceRef,`blockDocuments.${index}.sourceRef`),document=blockDocument(row.document,`blockDocuments.${index}.document`,limits.maxBlockNodes),definitionVersions=revisionsMap(row.definitionVersions,`blockDocuments.${index}.definitionVersions`),key=sourceKey(sourceRef)
    if(blockDocumentKeys.has(key))fail('validation',`duplicate block document ${key}`);blockDocumentKeys.add(key);blockBudget.nodes+=countBlockNodes(document);if(blockBudget.nodes>limits.maxBlockNodes)fail('validation','manifest exceeds total block node limit')
    blockDocuments.push(Object.freeze({sourceRef,document,version:boundedString(row.version,`blockDocuments.${index}.version`,128),definitionVersions}))
  }

  const omissionRows=array(root.omissions??[],'manifest.omissions',limits.maxEntities+limits.maxRevisions),omissions:FieldsExportManifest['omissions'][number][]=[]
  for(const [index,item] of omissionRows.entries()){const row=plain(item,`omissions.${index}`),reason=row.reason;if(reason!=='sensitive'&&reason!=='unauthorized')fail('validation','omission reason is invalid');omissions.push(Object.freeze({sourceRef:ref(row.sourceRef,`omissions.${index}.sourceRef`),fieldPath:fieldPath(row.fieldPath,`omissions.${index}.fieldPath`),reason}))}

  const normalized:FieldsExportManifest=Object.freeze({version:1,definitions:Object.freeze({groups:Object.freeze(groups),versions:Object.freeze(versions),optionsPages:Object.freeze(optionsPages),blocks:Object.freeze(blocks),blockVersions:Object.freeze(blockVersions)}),...(entities.length?{entities:Object.freeze(entities)}:{}),...(revisions.length?{revisions:Object.freeze(revisions)}:{}),...(options.length?{options:Object.freeze(options)}:{}),...(blockDocuments.length?{blockDocuments:Object.freeze(blockDocuments)}:{}),omissions:Object.freeze(omissions)})
  return Object.freeze({manifestHash:await fieldsRequestHash(normalized),registryVersion:registry.version,manifest:normalized})
}

function rowsOf<Row extends Record<string,unknown>>(value:unknown):readonly Row[]{if(Array.isArray(value))return value as Row[];if(typeof value==='object'&&value!==null&&Array.isArray((value as {rows?:unknown}).rows))return (value as {rows:Row[]}).rows;throw new FieldsLifecycleError('integrity','database adapter returned invalid rows')}
async function execRows<Row extends Record<string,unknown>>(db:FieldsReader,query:SQLWrapper):Promise<readonly Row[]>{return rowsOf<Row>(await db.execute(query))}
function d1Items(first:D1BatchItem,...rest:readonly D1BatchItem[]):readonly [D1BatchItem,...D1BatchItem[]]{return Object.freeze([first,...rest]) as readonly [D1BatchItem,...D1BatchItem[]]}
function normalizeScope(scope:FieldsImportScope):FieldsImportScope{
  const tenantKey=boundedString(scope.tenantKey,'scope.tenantKey',256),types=[...scope.entityTypes]
  if(types.length===0||types.length>256)fail('validation','scope.entityTypes must be bounded and non-empty','scope.entityTypes')
  const normalized=types.map((type,index)=>boundedString(type,`scope.entityTypes.${index}`,256)).sort()
  if(new Set(normalized).size!==normalized.length)fail('validation','scope.entityTypes contains duplicates')
  return Object.freeze({tenantKey,entityTypes:Object.freeze(normalized)})
}
function assertD1Scope(scope:FieldsImportScope):FieldsImportScope{const normalized=normalizeScope(scope);if(normalized.entityTypes.length>MAX_IMPORT_SCOPE_ENTITY_TYPES)fail('limit',`native D1 import scope requires ${normalized.entityTypes.length} entity types; maximum is ${MAX_IMPORT_SCOPE_ENTITY_TYPES}`,'scope.entityTypes');return normalized}
export async function assertScopeAuthorized(context:FieldsContext,scope:FieldsImportScope):Promise<string>{
  await assertFieldsAuthorized(context,'manageDefinitions',{entityType:'fields-import-scope',entityId:scope.tenantKey})
  const migration=await assertDefinitionMigration(context,scope.entityTypes)
  for(const entityType of scope.entityTypes)await assertFieldsAuthorized(context,'write',{entityType,entityId:'*'})
  return migration.policyVersion
}
async function assertCodeRegistry(codeRegistry:CodeFieldsRegistrySnapshot):Promise<void>{
  const actual=await fieldsRequestHash({version:codeRegistry.version,groups:codeRegistry.groups,optionsPages:codeRegistry.optionsPages,blocks:codeRegistry.blocks})
  if(actual!==codeRegistry.canonicalHash)fail('validation','code registry canonical hash mismatch')
}
function mappingKey(kind:string,value:string):string{return `${kind}:${value}`}

function hashUuid(hex:string):string{const clean=hex.slice(0,32).padEnd(32,'0').split('');clean[12]='4';clean[16]=(['8','9','a','b'][Number.parseInt(clean[16]??'0',16)%4])!;const value=clean.join('');return `${value.slice(0,8)}-${value.slice(8,12)}-${value.slice(12,16)}-${value.slice(16,20)}-${value.slice(20,32)}`}
async function deterministicRevisionId(manifestHash:string,sourceRevisionKey:string):Promise<string>{return hashUuid(await fieldsRequestHash({kind:'fields-import-revision',manifestHash,sourceRevisionKey}))}

async function remapFieldMap(group:FieldGroup,input:Readonly<Record<string,unknown>>,remappers:FieldsImportRemappers,mappings:Record<string,string>,conflicts:FieldsImportConflict[],sourceKeyValue:string,preserveEmptyLeaves:boolean):Promise<Readonly<Record<string,unknown>>>{
  const out:Record<string,unknown>={...input}
  const remapFields=async(definitions:readonly AnyFieldDefinition[],source:Record<string,unknown>,target:Record<string,unknown>,path:string):Promise<void>=>{
    for(const definition of definitions){
      const value=source[definition.key];if(value===undefined)continue
      const fieldPathValue=`${path}.${definition.key}`
      if(definition.type==='password')fail('validation',`password import is forbidden at ${fieldPathValue}`)
      if(definition.type==='group'&&value&&typeof value==='object'&&!Array.isArray(value)){const child={...(value as Record<string,unknown>)};await remapFields((definition.settings as {fields:readonly AnyFieldDefinition[]}).fields,value as Record<string,unknown>,child,fieldPathValue);target[definition.key]=Object.freeze(child);continue}
      if(definition.type==='repeater'&&Array.isArray(value)){const rows=[];for(const [index,rowRaw] of value.entries()){const row=plain(rowRaw,`${fieldPathValue}.${index}`),values=plain(row.values,`${fieldPathValue}.${index}.values`),mapped={...values};await remapFields((definition.settings as {fields:readonly AnyFieldDefinition[]}).fields,values,mapped,`${fieldPathValue}.${index}.values`);rows.push(Object.freeze({...row,values:Object.freeze(mapped)}))}target[definition.key]=Object.freeze(rows);continue}
      if(definition.type==='flexible'&&Array.isArray(value)){const rows=[];for(const [index,rowRaw] of value.entries()){const row=plain(rowRaw,`${fieldPathValue}.${index}`),layout=(definition.settings as {layouts:readonly {key:string;fields:readonly AnyFieldDefinition[]}[]}).layouts.find((item)=>item.key===row.layoutKey);if(!layout)fail('validation',`unknown flexible layout at ${fieldPathValue}.${index}`);const values=plain(row.values,`${fieldPathValue}.${index}.values`),mapped={...values};await remapFields(layout.fields,values,mapped,`${fieldPathValue}.${index}.values`);rows.push(Object.freeze({...row,values:Object.freeze(mapped)}))}target[definition.key]=Object.freeze(rows);continue}
      if(definition.type==='clone'||(preserveEmptyLeaves&&value===null&&!definition.required))continue
      if(definition.type==='entity'||definition.type==='entityLink'){
        if(value===null){target[definition.key]=null;continue}
        const sourceRef=entityValueRef(value,fieldPathValue),mapped=await remappers.entity(sourceRef)
        if(!mapped){conflicts.push(Object.freeze({section:'entities',sourceKey:sourceKeyValue,kind:'missingDependency'}));continue}
        mappings[mappingKey('entity',sourceKey(sourceRef))]=sourceKey(mapped);target[definition.key]=entityValue(value,mapped);continue
      }
      if(definition.type==='relationship'){
        if(!Array.isArray(value))fail('validation',`${fieldPathValue} must be an array`);const mappedValues=[]
        for(const item of value){const sourceRef=entityValueRef(item,fieldPathValue),mapped=await remappers.entity(sourceRef);if(!mapped){conflicts.push(Object.freeze({section:'entities',sourceKey:sourceKeyValue,kind:'missingDependency'}));continue}mappings[mappingKey('entity',sourceKey(sourceRef))]=sourceKey(mapped);mappedValues.push(entityValue(item,mapped))}target[definition.key]=Object.freeze(mappedValues);continue
      }
      if(definition.type==='image'||definition.type==='file'){
        if(value===null){target[definition.key]=null;continue}const media=plain(value,fieldPathValue) as unknown as MediaFieldRef,mapped=await remappers.media(media);if(!mapped){conflicts.push(Object.freeze({section:'entities',sourceKey:sourceKeyValue,kind:'missingDependency'}));continue}mappings[mappingKey('media',media.id)]=mapped.id;target[definition.key]=mapped;continue
      }
      if(definition.type==='gallery'){
        if(!Array.isArray(value))fail('validation',`${fieldPathValue} must be an array`);const mappedValues=[];for(const item of value){const media=plain(item,fieldPathValue) as unknown as MediaFieldRef,mapped=await remappers.media(media);if(!mapped){conflicts.push(Object.freeze({section:'entities',sourceKey:sourceKeyValue,kind:'missingDependency'}));continue}mappings[mappingKey('media',media.id)]=mapped.id;mappedValues.push(mapped)}target[definition.key]=Object.freeze(mappedValues);continue
      }
      if(definition.type==='taxonomy'){
        if(value===null){target[definition.key]=null;continue}const items=Array.isArray(value)?value:[value],mappedValues=[];for(const item of items){const term=plain(item,fieldPathValue) as unknown as TermFieldRef,mapped=await remappers.term(term);if(!mapped){conflicts.push(Object.freeze({section:'entities',sourceKey:sourceKeyValue,kind:'missingDependency'}));continue}mappings[mappingKey('term',`${term.taxonomy}:${term.id}`)]=`${mapped.taxonomy}:${mapped.id}`;mappedValues.push(mapped)}target[definition.key]=Array.isArray(value)?Object.freeze(mappedValues):(mappedValues[0]??null);continue
      }
      if(definition.type==='user'){
        if(value===null){target[definition.key]=null;continue}const items=Array.isArray(value)?value:[value],mappedValues=[];for(const item of items){const user=plain(item,fieldPathValue),id=boundedString(user.id,`${fieldPathValue}.id`,512),mapped=await remappers.user(id);if(!mapped){conflicts.push(Object.freeze({section:'entities',sourceKey:sourceKeyValue,kind:'missingDependency'}));continue}mappings[mappingKey('user',id)]=mapped;mappedValues.push(Object.freeze({id:mapped}))}target[definition.key]=Array.isArray(value)?Object.freeze(mappedValues):(mappedValues[0]??null);continue
      }
    }
  }
  await remapFields(group.fields,input,out,group.key)
  return Object.freeze(out)
}
async function remapEntityValues(values:EntityFieldValueMap,versions:Readonly<Record<string,number>>,manifest:FieldsExportManifest,remappers:FieldsImportRemappers,mappings:Record<string,string>,conflicts:FieldsImportConflict[],sourceKeyValue:string,projectClones: (group: FieldGroup) => FieldGroup,preserveEmptyLeaves=false):Promise<EntityFieldValueMap>{
  const out:Record<string,Readonly<Record<string,unknown>>>={}
  for(const [groupKey,map] of Object.entries(values)){const revision=versions[groupKey];if(!revision)fail('validation',`missing pinned version for ${groupKey}`);const definition=manifest.definitions.versions.find((item)=>item.groupKey===groupKey&&item.revision===revision)?.definition;if(!definition)fail('integrity',`missing manifest definition ${groupKey}@${revision}`);out[groupKey]=await remapFieldMap(projectClones(definition),map,remappers,mappings,conflicts,sourceKeyValue,preserveEmptyLeaves)}
  return Object.freeze(out)
}
export const describeConflicts = (conflicts: readonly FieldsImportConflict[]) => conflicts.slice(0, 5).map(({ sourceKey, kind }) => `${sourceKey} (${kind})`).join(', ') + (conflicts.length > 5 ? ` and ${conflicts.length - 5} more` : '')
export const describeReadOnly = (conflicts: readonly FieldsImportConflict[]) => `not allowed without fields.editReadOnly: ${conflicts.slice(0, 5).map(({ sourceKey }) => sourceKey).join(', ')}${conflicts.length > 5 ? ` and ${conflicts.length - 5} more` : ''}`
type VersionInUse = { readonly key: string; readonly revision: number }
/** The versions of blocks and groups that these blocks name. */
function versionsInUse(roots: readonly BlockNode[]) {
  const blocks = new Map<string, VersionInUse>(), groups = new Map<string, VersionInUse>()
  const walk = (nodes: readonly BlockNode[]) => {
    for (const node of nodes) {
      if (node.kind === 'reusable') continue
      blocks.set(`${node.type}@${node.blockDefinitionRevision}`, { key: node.type, revision: node.blockDefinitionRevision })
      for (const { groupKey, definitionRevision } of node.fieldGroups) groups.set(`${groupKey}@${definitionRevision}`, { key: groupKey, revision: definitionRevision })
      walk(node.children ?? [])
    }
  }
  walk(roots)
  return { blocks, groups }
}
async function remapBlockReusableIds(document:BlockDocument,remappers:FieldsImportRemappers,mappings:Record<string,string>,conflicts:FieldsImportConflict[],sourceKeyValue:string):Promise<BlockDocument>{
  const walk=async(nodes:BlockDocument['roots']):Promise<BlockDocument['roots']>=>Object.freeze(await Promise.all(nodes.map(async(node)=>{if(node.kind==='reusable'){const mapped=await remappers.reusableBlock(node.reusableId);if(!mapped){const sourceKey=`reusableBlock:${node.reusableId}`;if(!conflicts.some((conflict)=>conflict.sourceKey===sourceKey))conflicts.push(Object.freeze({section:'blockDocuments',sourceKey,kind:'missingDependency'}));return node}mappings[mappingKey('reusable',node.reusableId)]=mapped;return Object.freeze({...node,reusableId:mapped})}return Object.freeze({...node,...(node.children?{children:await walk(node.children)}:{})})})))
  return Object.freeze({version:1,roots:await walk(document.roots)})
}

interface FieldsValueCorpusSnapshot { readonly scope:FieldsImportScope; readonly nodes:readonly FieldStorageValue[]; readonly documents:readonly FieldStorageValue[]; readonly revisions:readonly FieldStorageValue[]; readonly groups:readonly FieldStorageValue[]; readonly groupVersions:readonly FieldStorageValue[]; readonly options:readonly FieldStorageValue[]; readonly optionVersions:readonly FieldStorageValue[]; readonly blocks:readonly FieldStorageValue[]; readonly blockVersions:readonly FieldStorageValue[] }
function corpusJson(value:unknown,field:string):FieldStorageValue{if(typeof value!=='string')return snapshotStorage(value,field);try{return snapshotStorage(JSON.parse(value) as unknown,field)}catch{return fail('integrity',`${field} contains invalid JSON`)}}
function storedJsonText(value:unknown,field:string):string{if(typeof value==='string'){corpusJson(value,field);return value}return JSON.stringify(snapshotStorage(value,field))}
function corpusDate(value:unknown,field:string):string{const date=value instanceof Date?value:new Date(String(value));if(Number.isNaN(date.getTime()))return fail('integrity',`${field} contains an invalid timestamp`);return date.toISOString()}
function corpusInteger(value:unknown,field:string):number{const number=Number(value);if(!Number.isSafeInteger(number))return fail('integrity',`${field} contains an invalid integer`);return number}
function corpusNullableString(value:unknown):string|null{return value===null||value===undefined?null:String(value)}
function corpusNullableBoolean(value:unknown,field:string):boolean|null{if(value===null||value===undefined)return null;if(value===true||value===1||value==='1')return true;if(value===false||value===0||value==='0')return false;return fail('integrity',`${field} contains an invalid boolean`)}
function canonicalNodeRow(row:Record<string,unknown>):FieldStorageValue{return snapshotStorage({entityType:String(row.entityType),entityId:String(row.entityId),groupKey:String(row.groupKey),definitionRevision:corpusInteger(row.definitionRevision,'node.definitionRevision'),fieldKey:String(row.fieldKey),path:String(row.path),nodeKind:String(row.nodeKind),ordinal:corpusInteger(row.ordinal,'node.ordinal'),isNull:corpusNullableBoolean(row.isNull,'node.isNull')??false,valueText:corpusNullableString(row.valueText),valueNumber:corpusNullableString(row.valueNumber),valueBoolean:corpusNullableBoolean(row.valueBoolean,'node.valueBoolean'),valueDateTime:corpusNullableString(row.valueDateTime),valueRef:corpusNullableString(row.valueRef),valueJson:row.valueJson===null||row.valueJson===undefined?null:corpusJson(row.valueJson,'node.valueJson'),hostSessionId:corpusNullableString(row.hostSessionId)},'node')}
function canonicalDocumentRow(row:Record<string,unknown>):FieldStorageValue{return snapshotStorage({entityType:String(row.entityType),entityId:String(row.entityId),version:corpusInteger(row.version,'document.version'),document:corpusJson(row.document,'document.document'),definitionVersions:corpusJson(row.definitionVersions,'document.definitionVersions'),hostSessionId:corpusNullableString(row.hostSessionId)},'document')}
function canonicalRevisionRow(row:Record<string,unknown>):FieldStorageValue{return snapshotStorage({id:String(row.id),entityType:String(row.entityType),entityId:String(row.entityId),parentRevisionId:String(row.parentRevisionId),parentAutosaveId:corpusNullableString(row.parentAutosaveId),kind:String(row.kind),retentionClass:corpusNullableString(row.retentionClass),definitionVersions:corpusJson(row.definitionVersions,'revision.definitionVersions'),values:corpusJson(row.values,'revision.values'),blockDocument:row.blockDocument===null||row.blockDocument===undefined?null:corpusJson(row.blockDocument,'revision.blockDocument'),createdAt:corpusDate(row.createdAt,'revision.createdAt'),createdBy:String(row.createdBy),sourceVersion:String(row.sourceVersion),hostSessionId:corpusNullableString(row.hostSessionId)},'revision')}
function canonicalCurrentDefinitionRow(row:Record<string,unknown>,field:string):FieldStorageValue{return snapshotStorage({key:String(row.key),origin:String(row.origin),version:corpusInteger(row.version,`${field}.version`),active:corpusNullableBoolean(row.active,`${field}.active`)??false,currentRevision:corpusInteger(row.currentRevision,`${field}.currentRevision`),canonicalHash:String(row.canonicalHash),definition:corpusJson(row.definition,`${field}.definition`),shadowedDbVersion:row.shadowedDbVersion===null||row.shadowedDbVersion===undefined?null:corpusInteger(row.shadowedDbVersion,`${field}.shadowedDbVersion`),hostSessionId:corpusNullableString(row.hostSessionId)},field)}
function canonicalDefinitionVersionRow(row:Record<string,unknown>,keyField:'groupKey'|'optionsKey'|'blockKey',field:string):FieldStorageValue{return snapshotStorage({[keyField]:String(row[keyField]),revision:corpusInteger(row.revision,`${field}.revision`),canonicalHash:String(row.canonicalHash),definition:corpusJson(row.definition,`${field}.definition`),origin:String(row.origin),hostSessionId:corpusNullableString(row.hostSessionId)},field)}
type ValueCorpusPart = Exclude<keyof FieldsValueCorpusSnapshot, 'scope'>
type CorpusRow = Record<string, unknown>
type ValueCorpusRows = Record<ValueCorpusPart, readonly CorpusRow[]>
type ValueCorpusSelection = {
  columns: Readonly<Record<string, string>>
  source: SQLWrapper
  order: SQLWrapper
}

function valueCorpusSelections(scope: FieldsImportScope): Record<ValueCorpusPart, ValueCorpusSelection> {
  const types = sql.join(scope.entityTypes.map(type => sql`${type}`), sql`, `)
  const entityScope = sql`entity_type IN (${types})`
  const definition = {
    key: 'key', origin: 'origin', version: 'version', active: 'active', currentRevision: 'current_revision',
    canonicalHash: 'canonical_hash', definition: 'definition', shadowedDbVersion: 'shadowed_db_version',
    hostSessionId: 'host_session_id',
  }
  const version = {
    revision: 'revision', canonicalHash: 'canonical_hash', definition: 'definition',
    origin: 'origin', hostSessionId: 'host_session_id',
  }
  return {
    nodes: {
      columns: {
        entityType: 'entity_type', entityId: 'entity_id', groupKey: 'group_key',
        definitionRevision: 'definition_revision', fieldKey: 'field_key', path: 'path', nodeKind: 'node_kind',
        ordinal: 'ordinal', isNull: 'is_null', valueText: 'value_text', valueNumber: 'value_number',
        valueBoolean: 'value_boolean', valueDateTime: 'value_date_time', valueRef: 'value_ref',
        valueJson: 'value_json', hostSessionId: 'host_session_id',
      },
      source: sql`FROM field_value_nodes WHERE ${entityScope} OR entity_type = 'options'`,
      order: sql`entity_type, entity_id, group_key, path`,
    },
    documents: {
      columns: { entityType: 'entity_type', entityId: 'entity_id', version: 'version',
        document: 'document', definitionVersions: 'definition_versions', hostSessionId: 'host_session_id' },
      source: sql`FROM field_block_documents WHERE ${entityScope}`,
      order: sql`entity_type, entity_id`,
    },
    revisions: {
      columns: {
        id: 'id', entityType: 'entity_type', entityId: 'entity_id', parentRevisionId: 'parent_revision_id',
        parentAutosaveId: 'parent_autosave_id', kind: 'kind', retentionClass: 'retention_class',
        definitionVersions: 'definition_versions', values: 'values', blockDocument: 'block_document',
        createdAt: 'created_at', createdBy: 'created_by', sourceVersion: 'source_version', hostSessionId: 'host_session_id',
      },
      source: sql`FROM field_revisions WHERE ${entityScope}`,
      order: sql`entity_type, entity_id, created_at, id`,
    },
    groups: { columns: { ...definition, createdAt: 'created_at', updatedAt: 'updated_at' },
      source: sql`FROM field_group_definitions`, order: sql`key` },
    groupVersions: { columns: { groupKey: 'group_key', ...version, createdAt: 'created_at' },
      source: sql`FROM field_definition_versions`, order: sql`group_key, revision` },
    options: { columns: definition, source: sql`FROM field_options_definitions`, order: sql`key` },
    optionVersions: { columns: { optionsKey: 'options_key', ...version },
      source: sql`FROM field_options_definition_versions`, order: sql`options_key, revision` },
    blocks: { columns: definition, source: sql`FROM field_block_definitions`, order: sql`key` },
    blockVersions: { columns: { blockKey: 'block_key', ...version },
      source: sql`FROM field_block_definition_versions`, order: sql`block_key, revision` },
  }
}

async function readValueCorpusRows(db: FieldsReader, scope: FieldsImportScope, compact: boolean): Promise<ValueCorpusRows> {
  const selections = valueCorpusSelections(scope)
  const sections = Object.entries(selections) as [ValueCorpusPart, ValueCorpusSelection][]
  const rows = Object.fromEntries(sections.map(([part]) => [part, []])) as unknown as Record<ValueCorpusPart, CorpusRow[]>
  if (!compact) {
    for (const [part, { columns, source, order }] of sections) {
      const projection = sql.join(Object.entries(columns).map(([alias, column]) => sql`${sql.identifier(column)} AS ${sql.identifier(alias)}`), sql`, `)
      rows[part] = [...await execRows<CorpusRow>(db, sql`SELECT ${projection} ${source} ORDER BY ${order}`)]
    }
    return rows
  }
  const statements = sections.map(([part, { columns, source, order }]) => {
    // Preserve a slot for every nullable column in the positional projection.
    const projection = sql.join(Object.values(columns).map(column => sql`json_array(${sql.identifier(column)})`), sql`, `)
    return sql`SELECT ${part} AS part, row_number() OVER (ORDER BY ${order}) AS position,
      CAST(json_array(${projection}) AS TEXT) AS payload ${source}`
  })
  const partitions: SQLWrapper[] = []
  const reads: SQLWrapper[] = []
  // D1 limits compound SELECT width. Keep each union in its own materialized query.
  for (let offset = 0; offset < statements.length; offset += 3) {
    const name = sql.identifier(`corpus_${offset}`)
    partitions.push(sql`${name} AS MATERIALIZED (${sql.join(statements.slice(offset, offset + 3), sql` UNION ALL `)})`)
    reads.push(sql`SELECT part, position, payload FROM ${name}`)
  }
  const observed = await execRows<{ part: ValueCorpusPart; payload: unknown }>(db,
    sql`WITH ${sql.join(partitions, sql`, `)} ${sql.join(reads, sql` UNION ALL `)} ORDER BY part, position`)
  for (const { part, payload } of observed) {
    if (!Object.hasOwn(selections, part)) fail('integrity', 'D1 Fields corpus projection has an unknown section')
    const keys = Object.keys(selections[part].columns)
    const values: unknown = typeof payload === 'string' ? JSON.parse(payload) : payload
    if (!Array.isArray(values) || values.length !== keys.length) fail('integrity', 'D1 Fields corpus projection is malformed')
    rows[part].push(Object.fromEntries(keys.map((key, index) => {
      const cell: unknown = values[index]
      if (!Array.isArray(cell) || cell.length > 1) fail('integrity', 'D1 Fields corpus cell is malformed')
      return [key, cell[0] ?? null]
    })))
  }
  return rows
}

function canonicalValueCorpus(scope: FieldsImportScope, rows: ValueCorpusRows): FieldsValueCorpusSnapshot {
  return Object.freeze({
    scope,
    nodes: Object.freeze(rows.nodes.map(canonicalNodeRow)),
    documents: Object.freeze(rows.documents.map(canonicalDocumentRow)),
    revisions: Object.freeze(rows.revisions.map(canonicalRevisionRow)),
    groups: Object.freeze(rows.groups.map(row => canonicalCurrentDefinitionRow(row, 'group'))),
    groupVersions: Object.freeze(rows.groupVersions.map(row => canonicalDefinitionVersionRow(row, 'groupKey', 'groupVersion'))),
    options: Object.freeze(rows.options.map(row => canonicalCurrentDefinitionRow(row, 'options'))),
    optionVersions: Object.freeze(rows.optionVersions.map(row => canonicalDefinitionVersionRow(row, 'optionsKey', 'optionVersion'))),
    blocks: Object.freeze(rows.blocks.map(row => canonicalCurrentDefinitionRow(row, 'block'))),
    blockVersions: Object.freeze(rows.blockVersions.map(row => canonicalDefinitionVersionRow(row, 'blockKey', 'blockVersion'))),
  })
}

async function readValueCorpus(db: FieldsReader, scope: FieldsImportScope, compact = false): Promise<FieldsValueCorpusSnapshot> {
  return canonicalValueCorpus(scope, await readValueCorpusRows(db, scope, compact))
}
async function hashValueCorpus(snapshot:FieldsValueCorpusSnapshot):Promise<string>{return fieldsRequestHash(snapshot)}
async function valueCorpusVersion(db:FieldsReader,scope:FieldsImportScope):Promise<string>{return hashValueCorpus(await readValueCorpus(db,scope))}

type ImportedEntity = NonNullable<FieldsExportManifest['entities']>[number]
/** Records of this site that stay as they are with `keep`, or of which the file has everything with `replace`. */
interface WholeRecords { readonly keep?: readonly RecordRef[]; readonly replace?: readonly RecordRef[] }
/**
 * What such a record has here and not in the file goes away: the values of groups that the file knows, and its blocks. A group with a password
 * keeps the password, as when it is in the file.
 */
async function emptyWhatIsMissing(
  db: FieldsReader, records: readonly RecordRef[], versions: readonly FieldDefinitionVersionExport[], entities: ImportedEntity[],
  documents: NonNullable<FieldsExportManifest['blockDocuments']>[number][], context: FieldsContext,
): Promise<void> {
  if (records.length === 0) return
  const types = sql.join([...new Set(records.map(({ type }) => type))].map((type) => sql`${type}`), sql`, `), nothing: EntityFieldValueMap[string] = Object.freeze({})
  const wanted = new Map(records.map(({ type, id }) => [`${type}:${id}`, Object.freeze({ entityType: type, entityId: id })])), here = new Map<string, Set<string>>()
  const placeOf = new Map(entities.map(({ sourceRef }, index) => [sourceKey(sourceRef), index])), withBlocks = new Set(documents.map(({ sourceRef }) => sourceKey(sourceRef))), lastOf = new Map<string, number>()
  for (const { groupKey, revision } of versions) lastOf.set(groupKey, Math.max(revision, lastOf.get(groupKey) ?? 0))
  for (const { type, id, groupKey } of await execRows<{ type: string; id: string; groupKey: string | null }>(db, sql`
    SELECT DISTINCT entity_type AS type, entity_id AS id, group_key AS "groupKey" FROM field_value_nodes WHERE entity_type IN (${types})
    UNION ALL SELECT entity_type, entity_id, NULL FROM field_block_documents WHERE entity_type IN (${types})`)) {
    const at = `${type}:${id}`, sourceRef = wanted.get(at)
    if (!sourceRef) continue
    if (groupKey !== null) here.set(at, (here.get(at) ?? new Set<string>()).add(groupKey))
    else if (!withBlocks.has(at)) {
      await assertFieldsAuthorized(context, 'write', sourceRef)
      documents.push(Object.freeze({ sourceRef, document: Object.freeze({ version: 1, roots: Object.freeze([]) }), version: '1', definitionVersions: Object.freeze({}) }))
    }
  }
  for (const [at, groups] of here) {
    const sourceRef = wanted.get(at)!, index = placeOf.get(at), entity: ImportedEntity = index === undefined ? { sourceRef, values: {}, definitionVersions: {} } : entities[index]!
    const gone = [...groups].filter((groupKey) => lastOf.has(groupKey) && !Object.hasOwn(entity.values, groupKey)).sort()
    if (gone.length === 0) continue
    await assertFieldsAuthorized(context, 'write', sourceRef)
    const emptied: ImportedEntity = Object.freeze({
      sourceRef, values: Object.freeze({ ...entity.values, ...Object.fromEntries(gone.map((groupKey) => [groupKey, nothing])) }),
      definitionVersions: Object.freeze({ ...entity.definitionVersions, ...Object.fromEntries(gone.map((groupKey) => [groupKey, lastOf.get(groupKey)!])) }),
    })
    if (index === undefined) entities.push(emptied)
    else entities[index] = emptied
  }
}

export async function planFieldsImport(db:FieldsReader,scopeInput:FieldsImportScope,parsed:ParsedFieldsImport,policy:FieldsImportConflictPolicy,remappers:FieldsImportRemappers,registry:FieldTypeRegistry,codeRegistry:CodeFieldsRegistrySnapshot,context:FieldsContext,{keep:keepRecords=[],replace:replaceRecords=[]}:WholeRecords={}):Promise<FieldsImportPlan>{
  const scope=normalizeScope(scopeInput)
  if(!['reject','preserveDestination','replaceMapped'].includes(policy))fail('validation','invalid import conflict policy')
  const authorizationPolicyVersion=await assertScopeAuthorized(context,scope)
  if(parsed.registryVersion!==registry.version)fail('stale-version','field type registry changed since parse')
  await assertCodeRegistry(codeRegistry)
  const mappings:Record<string,string>={},conflicts:FieldsImportConflict[]=[]
  const projectClones = createPortableCloneProjector(parsed.manifest.definitions.versions)
  // A record that is kept stays as it is, with its blocks and its versions.
  const keep=new Set(keepRecords.map(({type,id})=>`${type}:${id}`)),recordsHere=new Map<string,Promise<boolean>>()
  const isKept=async(record:EntityRef):Promise<boolean>=>{
    if(policy!=='preserveDestination')return false
    const at=sourceKey(record),ofRecord=sql`entity_type=${record.entityType} AND entity_id=${record.entityId}`;if(keep.has(at))return true
    const found=recordsHere.get(at)??execRows(db,sql`SELECT 1 AS present WHERE EXISTS (SELECT 1 FROM field_value_nodes WHERE ${ofRecord}) OR EXISTS (SELECT 1 FROM field_block_documents WHERE ${ofRecord}) OR EXISTS (SELECT 1 FROM field_revisions WHERE ${ofRecord})`).then((rows)=>rows.length>0)
    recordsHere.set(at,found);return found
  }
  const entityOut:NonNullable<FieldsExportManifest['entities']>[number][]=[]
  for(const item of parsed.manifest.entities??[]){
    if(!scope.entityTypes.includes(item.sourceRef.entityType))fail('access-denied','import scope is unavailable')
    const mapped=await remappers.entity(item.sourceRef);if(!mapped){conflicts.push(Object.freeze({section:'entities',sourceKey:sourceKey(item.sourceRef),kind:'missingDependency'}));continue}
    if(!scope.entityTypes.includes(mapped.entityType))fail('access-denied','mapped entity falls outside import scope')
    await assertFieldsAuthorized(context,'write',mapped)
    mappings[mappingKey('entity',sourceKey(item.sourceRef))]=sourceKey(mapped)
    if(await isKept(mapped)){conflicts.push(Object.freeze({section:'entities',sourceKey:sourceKey(mapped),kind:'exists'}));continue}
    entityOut.push(Object.freeze({sourceRef:mapped,values:await remapEntityValues(item.values,item.definitionVersions,parsed.manifest,remappers,mappings,conflicts,sourceKey(item.sourceRef),projectClones,true),definitionVersions:item.definitionVersions}))
  }
  const revisionOut:FieldsRevisionExport[]=[]
  for (const item of parsed.manifest.revisions ?? []) {
    const missing = () => conflicts.push(Object.freeze({
      section: 'revisions', sourceKey: item.sourceRevisionKey, kind: 'missingDependency',
    }))
    const mapped = await remappers.entity(item.sourceRef)
    if (!mapped) { missing(); continue }
    if (!scope.entityTypes.includes(mapped.entityType)) fail('access-denied', 'mapped revision falls outside import scope')
    await assertFieldsAuthorized(context, 'write', mapped)
    if (await isKept(mapped)) continue
    const user = await remappers.user(item.createdBySourceId)
    const parent = remappers.parentRevision
      ? await remappers.parentRevision(item.parentRevisionKey, item.sourceRef)
      : item.parentRevisionKey
    if (!user || parent === null) { missing(); continue }
    const parentRevisionKey = boundedString(parent, 'revisions.parentRevisionKey', 512)
    mappings[mappingKey('user', item.createdBySourceId)] = user
    revisionOut.push(Object.freeze({
      ...item, sourceRef: mapped, createdBySourceId: user, parentRevisionKey,
      values: await remapEntityValues(item.values, item.definitionVersions, parsed.manifest, remappers, mappings, conflicts, item.sourceRevisionKey, projectClones),
      ...(item.blockDocument ? { blockDocument: await remapBlockReusableIds(item.blockDocument, remappers, mappings, conflicts, item.sourceRevisionKey) } : {}),
    }))
  }
  const optionOut:NonNullable<FieldsExportManifest['options']>[number][]=[]
  for(const item of parsed.manifest.options??[]){await assertFieldsAuthorized(context,'write',{entityType:'options',entityId:item.pageKey});optionOut.push(Object.freeze({...item,values:await remapEntityValues(item.values,item.definitionVersions,parsed.manifest,remappers,mappings,conflicts,`options:${item.pageKey}`,projectClones,true)}))}
  const blockOut:NonNullable<FieldsExportManifest['blockDocuments']>[number][]=[]
  for(const item of parsed.manifest.blockDocuments??[]){const mapped=await remappers.entity(item.sourceRef);if(!mapped){conflicts.push(Object.freeze({section:'blockDocuments',sourceKey:sourceKey(item.sourceRef),kind:'missingDependency'}));continue}if(!scope.entityTypes.includes(mapped.entityType))fail('access-denied','mapped block document falls outside import scope');await assertFieldsAuthorized(context,'write',mapped);if(await isKept(mapped)){conflicts.push(Object.freeze({section:'blockDocuments',sourceKey:sourceKey(mapped),kind:'exists'}));continue}blockOut.push(Object.freeze({...item,sourceRef:mapped,document:await remapBlockReusableIds(item.document,remappers,mappings,conflicts,sourceKey(item.sourceRef))}))}

  if (policy === 'replaceMapped' && replaceRecords.length > 0) {
    // The file says that it does not have the fields of these, so they are not empty there.
    const leftOut = new Set<string>()
    for (const { sourceRef, reason } of parsed.manifest.omissions) {
      const mapped = reason === 'unauthorized' && sourceRef.entityType !== 'options' ? await remappers.entity(sourceRef) : null
      if (mapped) leftOut.add(sourceKey(mapped))
    }
    const whole = replaceRecords.filter(({ type, id }) => scope.entityTypes.includes(type) && !leftOut.has(`${type}:${id}`))
    await emptyWhatIsMissing(db, whole, parsed.manifest.definitions.versions, entityOut, blockOut, context)
  }

  await authorizeImportedDefinitions(db,{manifest:parsed.manifest,policy},codeRegistry.optionsPages,context)

  // Destination lookups happen only after scope + concrete branch authorization above.
  const codeGroupKeys=new Set(codeRegistry.groups.map((item)=>item.key)),codeOptionKeys=new Set(codeRegistry.optionsPages.map((item)=>item.key)),codeBlockKeys=new Set(codeRegistry.blocks.map((item)=>item.key))
  for(const key of codeGroupKeys)mappings[mappingKey('code-group',key)]='1'
  for(const key of codeOptionKeys)mappings[mappingKey('code-options',key)]='1'
  for(const key of codeBlockKeys)mappings[mappingKey('code-block',key)]='1'
  const groupRows=await execRows<Record<string,unknown>>(db,sql`SELECT key,origin,current_revision AS "currentRevision",canonical_hash AS "canonicalHash",active FROM field_group_definitions`),destGroups=new Set(groupRows.map((row)=>String(row.key)))
  const optionRows=await execRows<Record<string,unknown>>(db,sql`SELECT key,origin,current_revision AS "currentRevision",canonical_hash AS "canonicalHash",active FROM field_options_definitions`),destOptions=new Set(optionRows.map((row)=>String(row.key)))
  const blockRows=await execRows<Record<string,unknown>>(db,sql`SELECT key,origin,current_revision AS "currentRevision",canonical_hash AS "canonicalHash",active FROM field_block_definitions`),destBlocks=new Set(blockRows.map((row)=>String(row.key)))
  const destinationGroupVersions=await execRows<Record<string,unknown>>(db,sql`SELECT group_key AS "groupKey",revision,canonical_hash AS "canonicalHash" FROM field_definition_versions ORDER BY group_key,revision`)
  const activeGroupKeys = new Set(parsed.manifest.definitions.groups.map(group => group.key))
  // A definition that is the same here is no conflict.
  const sameGroups = new Set<string>()
  for (const group of parsed.manifest.definitions.groups) {
    const row = groupRows.find(({ key }) => String(key) === group.key)
    if (row && String(row.canonicalHash) === await canonicalFieldGroupHash(group) && Boolean(row.active) === group.active) sameGroups.add(group.key)
  }
  const versionGroupKeys = new Set(parsed.manifest.definitions.versions.map(version => version.groupKey))
  for (const key of versionGroupKeys) {
    const existing = groupRows.find(row => String(row.key) === key)
    const sourceVersions = parsed.manifest.definitions.versions.filter(version => version.groupKey === key).sort((a, b) => a.revision - b.revision)
    const destination = destinationGroupVersions.filter(row => String(row.groupKey) === key)
    const maxRevision = Math.max(0, ...destination.map(row => Number(row.revision)))
    let allocated = 0
    const isActive = activeGroupKeys.has(key), kept = isActive && existing !== undefined && policy === 'preserveDestination' && !codeGroupKeys.has(key), same = sameGroups.has(key)
    const matchOf = ({ canonicalHash }: { canonicalHash: string }) => destination.find(row => String(row.canonicalHash) === canonicalHash)
    // The same group with an older version that is missing here gets all versions anew, and the last one is the current one again.
    const reuses = !isActive || (policy !== 'replaceMapped' && (same ? sourceVersions.every(matchOf) : kept))
    for (const sourceVersion of sourceVersions) {
      const match = matchOf(sourceVersion)
      const sourceKey = `${key}@${sourceVersion.revision}`
      const mapping = mappingKey('grouprev', sourceKey)
      // With `keep`, the values come with their version of the group, and the one that is here stays the current one.
      if (reuses && match) mappings[mapping] = String(Number(match.revision))
      else mappings[mapping] = String(maxRevision + ++allocated)
    }
  }
  const destinationBlockVersions=await execRows<Record<string,unknown>>(db,sql`SELECT block_key AS "blockKey",revision,canonical_hash AS "canonicalHash" FROM field_block_definition_versions ORDER BY block_key,revision`)
  // A document can have a block that is switched off. Its versions come along, and those that no document needs stay behind.
  const currentBlocks = new Set(parsed.manifest.definitions.blocks.map(({ key }) => key))
  const pins = versionsInUse([
    ...[...blockOut.map(({ document }) => document), ...revisionOut.map(({ blockDocument: document }) => document)].flatMap((document) => document?.roots ?? []),
    ...parsed.manifest.definitions.blockVersions.flatMap(({ definition }) => definition.template ?? []),
  ])
  const usedBlocks = new Set([...pins.blocks.values()].map(({ key }) => key))
  const blockVersions = parsed.manifest.definitions.blockVersions.filter(({ blockKey }) => currentBlocks.has(blockKey) || usedBlocks.has(blockKey))
  const codeBlockRevision = (key: string) => { const row = blockRows.find((block) => String(block.key) === key); return row?.origin === 'code' ? Number(row.currentRevision) : 1 }
  /** A template names versions, too. It is the same here only when they have the same numbers. */
  const samePins = (template: readonly BlockNode[] | undefined) => {
    const used = versionsInUse(template ?? [])
    return [...used.groups].every(([at, { revision }]) => mappings[mappingKey('grouprev', at)] === String(revision)) && [...used.blocks.values()].every(({ key, revision }) => {
      const source = blockVersions.find((version) => version.blockKey === key && version.revision === revision)
      return source ? destinationBlockVersions.some((row) => String(row.blockKey) === key && Number(row.revision) === revision && String(row.canonicalHash) === source.canonicalHash)
        : codeBlockKeys.has(key) && codeBlockRevision(key) === revision
    })
  }
  const sameBlocks = new Set<string>()
  for (const block of parsed.manifest.definitions.blocks) {
    const row = blockRows.find(({ key }) => String(key) === block.key)
    if (row && String(row.canonicalHash) === await fieldsRequestHash(block) && Boolean(row.active) && samePins(block.template)) sameBlocks.add(block.key)
  }
  for (const key of new Set(blockVersions.map(({ blockKey }) => blockKey))) {
    const destination = destinationBlockVersions.filter((row) => String(row.blockKey) === key), maxRevision = Math.max(0, ...destination.map((row) => Number(row.revision)))
    const isActive = currentBlocks.has(key), kept = isActive && destBlocks.has(key) && policy === 'preserveDestination' && !codeBlockKeys.has(key), same = sameBlocks.has(key)
    const matchOf = ({ canonicalHash, definition }: FieldBlockDefinitionVersionExport) => destination.find((row) => String(row.canonicalHash) === canonicalHash && samePins(definition.template))
    const sources = blockVersions.filter(({ blockKey }) => blockKey === key).sort((a, b) => a.revision - b.revision)
    const reuses = !isActive || (policy !== 'replaceMapped' && (same ? sources.every(matchOf) : kept))
    let allocated = 0
    for (const version of sources) {
      const at = `${key}@${version.revision}`, match = matchOf(version)
      if (reuses && match) mappings[mappingKey('blockrev', at)] = String(Number(match.revision))
      else mappings[mappingKey('blockrev', at)] = String(maxRevision + ++allocated)
    }
  }
  const missing = (sourceKey: string) => conflicts.push(Object.freeze({ section: 'definitions', sourceKey, kind: 'missingDependency' }))
  // The file does not have the blocks that are in the code there. When they are in the code here, too, this one counts.
  for (const [at, { key, revision }] of pins.blocks) {
    if (blockVersions.some((version) => version.blockKey === key && version.revision === revision)) continue
    if (codeBlockKeys.has(key)) mappings[mappingKey('blockrev', at)] = String(codeBlockRevision(key))
    else missing(`block:${at}`)
  }
  for (const [at, { key, revision }] of pins.groups) if (!parsed.manifest.definitions.versions.some((version) => version.groupKey === key && version.revision === revision)) missing(at)
  const samePages=new Set<string>()
  for(const page of parsed.manifest.definitions.optionsPages){
    const existing=optionRows.find((row)=>String(row.key)===page.key);if(existing&&String(existing.canonicalHash)===await fieldsRequestHash(__optionsLifecycleInternals.normalizeOptionsPage(page))&&Boolean(existing.active))samePages.add(page.key)
    const stays=existing!==undefined&&policy!=='replaceMapped'&&(samePages.has(page.key)||(policy==='preserveDestination'&&!codeOptionKeys.has(page.key)))
    mappings[mappingKey('optionsrev',page.key)]=String(Number(existing?.currentRevision??0)+(stays?0:1))
  }
  for(const group of parsed.manifest.definitions.groups)if(!sameGroups.has(group.key)&&(destGroups.has(group.key)||codeGroupKeys.has(group.key)))conflicts.push(Object.freeze({section:'definitions',sourceKey:group.key,kind:'exists'}))
  for(const page of parsed.manifest.definitions.optionsPages)if(!samePages.has(page.key)&&(destOptions.has(page.key)||codeOptionKeys.has(page.key)))conflicts.push(Object.freeze({section:'definitions',sourceKey:`options:${page.key}`,kind:'exists'}))
  for(const block of parsed.manifest.definitions.blocks)if(!sameBlocks.has(block.key)&&(destBlocks.has(block.key)||codeBlockKeys.has(block.key)))conflicts.push(Object.freeze({section:'definitions',sourceKey:`block:${block.key}`,kind:'exists'}))
  for(const item of optionOut){const found=await execRows<Record<string,unknown>>(db,sql`SELECT 1 AS present FROM field_value_nodes WHERE entity_type='options' AND entity_id=${item.pageKey} LIMIT 1`);if(found.length)conflicts.push(Object.freeze({section:'options',sourceKey:item.pageKey,kind:'exists'}))}
  for(const item of entityOut){const found=await execRows<Record<string,unknown>>(db,sql`SELECT 1 AS present FROM field_value_nodes WHERE entity_type=${item.sourceRef.entityType} AND entity_id=${item.sourceRef.entityId} LIMIT 1`);if(found.length)conflicts.push(Object.freeze({section:'entities',sourceKey:sourceKey(item.sourceRef),kind:'exists'}))}
  for(const item of blockOut){const found=await execRows<Record<string,unknown>>(db,sql`SELECT 1 AS present FROM field_block_documents WHERE entity_type=${item.sourceRef.entityType} AND entity_id=${item.sourceRef.entityId} LIMIT 1`);if(found.length)conflicts.push(Object.freeze({section:'blockDocuments',sourceKey:sourceKey(item.sourceRef),kind:'exists'}))}
  const transformed:FieldsExportManifest=Object.freeze({...parsed.manifest,definitions:Object.freeze({...parsed.manifest.definitions,blockVersions:Object.freeze(blockVersions)}),...(entityOut.length?{entities:Object.freeze(entityOut)}:{entities:undefined}),...(revisionOut.length?{revisions:Object.freeze(revisionOut)}:{revisions:undefined}),...(optionOut.length?{options:Object.freeze(optionOut)}:{options:undefined}),...(blockOut.length?{blockDocuments:Object.freeze(blockOut)}:{blockDocuments:undefined})})
  if (policy === 'replaceMapped' && !mayEditReadOnly(context) && !conflicts.some(({ kind }) => kind !== 'exists') && await anyReadOnly(db, parsed.manifest.definitions.versions)) {
    const draft = { policy, mappings, manifest: transformed } as unknown as FieldsImportPlan, records = await readRecordsBefore(db, scope), blocks = blocksOfImport(db, draft, codeRegistry)
    const asked = new Set(replaceRecords.map(({ type, id }) => `${type}:${id}`)), isHere = (at: string) => asked.has(at) || records.nodes.has(at) || records.documents.has(at)
    const replaced: { item: StagedItem }[] = []
    for (const section of ['entities', 'options', 'blockDocuments'] as const) for (const source of sectionItems(draft, section)) {
      if (!isHere(section === 'options' ? `options:${source.key}` : source.key)) continue
      replaced.push({ item: await normalizeStagedForPublish(db, draft, await prepareDataStagedItem(db, draft, source, records), registry, blocks, context) })
    }
    conflicts.push(...await readOnlyConflicts(db, draft, replaced, registry, context, isHere))
  }
  const valueCorpus=await valueCorpusVersion(db,scope)
  for(const item of revisionOut)mappings[mappingKey('revision',item.sourceRevisionKey)]=await deterministicRevisionId(await fieldsRequestHash({manifestHash:parsed.manifestHash,valueCorpus,scope}),item.sourceRevisionKey)
  const requiredAuthority=Object.freeze(scope.entityTypes.map((entityType)=>Object.freeze({entityType,branches:Object.freeze(['manageDefinitions','migrateDefinitions','write'] as const)})))
  const counts=Object.freeze({definitions:parsed.manifest.definitions.groups.length+parsed.manifest.definitions.versions.length+parsed.manifest.definitions.optionsPages.length+parsed.manifest.definitions.blocks.length+blockVersions.length,entities:entityOut.length,revisions:revisionOut.length,options:optionOut.length,blockDocuments:blockOut.length})
  const planMaterial={manifestHash:parsed.manifestHash,registryVersion:registry.version,codeRegistryVersion:codeRegistry.version,codeRegistryHash:codeRegistry.canonicalHash,valueCorpusVersion:valueCorpus,authorizationPolicyVersion,scope,requiredAuthority,mappings:Object.freeze({...mappings}),counts,conflicts:Object.freeze(conflicts),omissions:parsed.manifest.omissions,policy,manifest:transformed}
  const planId=await fieldsRequestHash(planMaterial)
  return Object.freeze({planId,...planMaterial})
}

interface ImportJournalRow extends Record<string,unknown>{importId:string;hostSessionId:string;manifestHash:string;planHash:string;state:FieldsImportJournal['state'];version:number|string;nextSection:string|null;nextOffset:number|string|null;highWaterMark:string|null;payload:unknown}
/** `fileParts` says in how many rows the file is, when it is too long for the journal on D1. The plan has it again after reading. */
interface PersistedImportPayload{readonly plan:FieldsImportPlan;readonly publishedValueCorpusVersion?:string;readonly fileParts?:number}
interface StagedItem{readonly kind:string;readonly action:'apply'|'skip'|'shadow';readonly after:FieldStorageValue;readonly before:FieldStorageValue|null}
function sameScope(a:FieldsImportScope,b:FieldsImportScope):boolean{return a.tenantKey===b.tenantKey&&JSON.stringify([...a.entityTypes].sort())===JSON.stringify([...b.entityTypes].sort())}
function planMaterial(plan:FieldsImportPlan):Omit<FieldsImportPlan,'planId'>{const {planId:_planId,...rest}=plan;return rest}
async function assertPlanIdentity(plan:FieldsImportPlan):Promise<void>{if(await fieldsRequestHash(planMaterial(plan))!==plan.planId)fail('integrity','import plan identity is invalid');if(await fieldsRequestHash(plan.manifest)===plan.manifestHash){/* transformed manifests can equal source when no mappings */}}
function parsePersistedPayload(value:unknown):PersistedImportPayload{const raw=typeof value==='string'?(()=>{try{return JSON.parse(value) as unknown}catch{fail('integrity','import journal payload is invalid JSON')}})():value,row=plain(raw,'journal.payload');if(!row.plan||typeof row.plan!=='object')fail('integrity','import journal plan is missing');return Object.freeze({plan:row.plan as FieldsImportPlan,...(typeof row.publishedValueCorpusVersion==='string'?{publishedValueCorpusVersion:row.publishedValueCorpusVersion}:{}),...(typeof row.fileParts==='number'?{fileParts:row.fileParts}:{})})}
/** As many characters of JSON as one row of D1 takes, whatever they are. */
const FILE_PART_CHARACTERS=600_000
const withoutFile=({plan:{manifest:_manifest,...plan},...payload}:PersistedImportPayload)=>({...payload,plan})
/** What the journal of a new import on D1 has, and the rows for a file that does not fit into it. */
function storedOnD1(plan:FieldsImportPlan):{readonly json:string;readonly file:readonly string[]}{
  const json=JSON.stringify({plan});if(d1ImportEncoder.encode(json).byteLength<=D1_ROW_BYTES)return {json,file:[]}
  const text=JSON.stringify(plan.manifest),file=Array.from({length:Math.ceil(text.length/FILE_PART_CHARACTERS)},(_,index)=>JSON.stringify({text:text.slice(index*FILE_PART_CHARACTERS,(index+1)*FILE_PART_CHARACTERS)}))
  return {json:JSON.stringify(withoutFile({plan,fileParts:file.length})),file}
}
async function withFile(db:FieldsReader,importId:string,payload:PersistedImportPayload):Promise<PersistedImportPayload>{
  if(payload.fileParts===undefined)return payload
  const rows=await execRows<{payload:unknown}>(db,sql`SELECT payload FROM fields_import_staging WHERE host_session_id=${importId} AND section=${FILE_SECTION} ORDER BY ordinal`)
  if(rows.length!==payload.fileParts)fail('integrity','the file of this import is not complete')
  const text=rows.map((row)=>String((typeof row.payload==='string'?JSON.parse(row.payload) as {text:unknown}:row.payload as {text:unknown}).text)).join('')
  return Object.freeze({...payload,plan:Object.freeze({...payload.plan,manifest:JSON.parse(text) as FieldsExportManifest})})
}
function journalFromRow(row:ImportJournalRow,payload:PersistedImportPayload):FieldsImportJournal{return Object.freeze({importId:String(row.importId),version:String(row.version),planId:payload.plan.planId,manifestHash:String(row.manifestHash),codeRegistryVersion:payload.plan.codeRegistryVersion,codeRegistryHash:payload.plan.codeRegistryHash,staging:Object.freeze({hostSessionId:String(row.hostSessionId),visibility:'hiddenUntilPublish' as const}),scope:payload.plan.scope,authorizationPolicyVersion:payload.plan.authorizationPolicyVersion,state:row.state,nextSection:row.nextSection as FieldsImportSection|null,nextOffset:Number(row.nextOffset??0)})}
export async function readJournal(db:FieldsReader,importId:string):Promise<{row:ImportJournalRow;payload:PersistedImportPayload;journal:FieldsImportJournal}|null>{const rows=await execRows<ImportJournalRow>(db,sql`SELECT import_id AS "importId",host_session_id AS "hostSessionId",manifest_hash AS "manifestHash",plan_hash AS "planHash",state,version,next_section AS "nextSection",next_offset AS "nextOffset",high_water_mark AS "highWaterMark",payload FROM fields_import_journal WHERE import_id=${importId} LIMIT 1`),row=rows[0];if(!row)return null;const payload=await withFile(db,String(row.hostSessionId),parsePersistedPayload(row.payload));return {row,payload,journal:journalFromRow(row,payload)}}
function commandVersion(value:string|null,field:string):number|null{if(value===null)return null;const n=Number(value);if(!Number.isSafeInteger(n)||n<0)fail('validation',`${field} must be a nonnegative integer string`);return n}
export async function planFieldsImportD1(db:FieldsReader,scopeInput:FieldsImportScope,parsed:ParsedFieldsImport,policy:FieldsImportConflictPolicy,remappers:FieldsImportRemappers,registry:FieldTypeRegistry,codeRegistry:CodeFieldsRegistrySnapshot,context:FieldsContext,records:WholeRecords={}):Promise<FieldsImportPlan>{assertD1Scope(scopeInput);return planFieldsImport(db,scopeInput,parsed,policy,remappers,registry,codeRegistry,context,records)}

function validateCommand(command:FieldsImportCommand,start=false):FieldsImportScope{boundedString(command.operationId,'command.operationId',512);boundedString(command.expectedPlanId,'command.expectedPlanId',128);boundedString(command.expectedManifestHash,'command.expectedManifestHash',128);const scope=normalizeScope(command.scope);if(command.expectedSection!==null&&!SECTIONS.includes(command.expectedSection))fail('validation','command.expectedSection is invalid');if(command.expectedOffset!==null&&(!Number.isSafeInteger(command.expectedOffset)||command.expectedOffset<0))fail('validation','command.expectedOffset is invalid');if(start&&(command.expectedJournalVersion!==null||command.expectedSection!==null||command.expectedOffset!==null))fail('validation','start command journal coordinates must all be null');if(!start)commandVersion(command.expectedJournalVersion,'command.expectedJournalVersion');return scope}
async function authorizePlan(context:FieldsContext,plan:FieldsImportPlan):Promise<string>{const policy=await assertScopeAuthorized(context,plan.scope);for(const item of plan.manifest.entities??[])await assertFieldsAuthorized(context,'write',item.sourceRef);for(const item of plan.manifest.revisions??[])await assertFieldsAuthorized(context,'write',item.sourceRef);for(const item of plan.manifest.blockDocuments??[])await assertFieldsAuthorized(context,'write',item.sourceRef);for(const item of plan.manifest.options??[])await assertFieldsAuthorized(context,'write',{entityType:'options',entityId:item.pageKey});return policy}
async function assertRuntimeBindings(db:FieldsReader,plan:FieldsImportPlan,registry:FieldTypeRegistry,codeRegistry:CodeFieldsRegistrySnapshot,checkCorpus:boolean):Promise<void>{if(registry.version!==plan.registryVersion)fail('stale-plan','field type registry changed');await assertCodeRegistry(codeRegistry);if(codeRegistry.version!==plan.codeRegistryVersion||codeRegistry.canonicalHash!==plan.codeRegistryHash)fail('stale-plan','code fields registry changed');if(checkCorpus&&await valueCorpusVersion(db,plan.scope)!==plan.valueCorpusVersion)fail('stale-plan','destination value corpus changed since plan')}
function countsForSection(plan:FieldsImportPlan,section:FieldsImportSection):number{return sectionItems(plan,section).length}
function firstSection(plan:FieldsImportPlan,startIndex=0):FieldsImportSection|null{for(let i=startIndex;i<SECTIONS.length;i++)if(countsForSection(plan,SECTIONS[i]!)>0)return SECTIONS[i]!;return null}
function sectionItems(plan:FieldsImportPlan,section:FieldsImportSection):readonly {kind:string;data:unknown;key:string}[]{
  const m=plan.manifest
  if(section==='definitions')return Object.freeze([...m.definitions.versions.map((data)=>({kind:'groupVersion',data,key:`${data.groupKey}@${data.revision}`})),...m.definitions.groups.map((data)=>({kind:'groupCurrent',data,key:data.key}))])
  if(section==='optionsPages')return Object.freeze(m.definitions.optionsPages.map((data)=>({kind:'optionsPage',data,key:data.key})))
  if(section==='blocks')return Object.freeze([...m.definitions.blockVersions.map((data)=>({kind:'blockVersion',data,key:`${data.blockKey}@${data.revision}`})),...m.definitions.blocks.map((data)=>({kind:'blockCurrent',data,key:data.key}))])
  if(section==='entities')return Object.freeze((m.entities??[]).map((data)=>({kind:'entity',data,key:sourceKey(data.sourceRef)})))
  if(section==='revisions')return Object.freeze((m.revisions??[]).map((data)=>({kind:'revision',data,key:data.sourceRevisionKey})))
  if(section==='options')return Object.freeze((m.options??[]).map((data)=>({kind:'optionsValues',data,key:data.pageKey})))
  return Object.freeze((m.blockDocuments??[]).map((data)=>({kind:'blockDocument',data,key:sourceKey(data.sourceRef)})))
}
function codeCollision(plan:FieldsImportPlan,kind:'group'|'options'|'block',key:string):boolean{return plan.mappings[mappingKey(kind==='group'?'code-group':kind==='options'?'code-options':'code-block',key)]==='1'}
async function emitImportEvent(tx:FieldsTransaction,onChange:OnFieldsImportChange|undefined,event:FieldsImportEvent):Promise<void>{for(const query of onChange?.(event)??[])await tx.execute(query)}
export function importEvent(kind:FieldsImportEvent['kind'],operationId:string,journal:FieldsImportJournal,plan:FieldsImportPlan,principalId:string):FieldsImportEvent{return Object.freeze({kind,operationId,importId:journal.importId,userId:principalId,planId:plan.planId,manifestHash:plan.manifestHash,state:journal.state,version:journal.version,nextSection:journal.nextSection,nextOffset:journal.nextOffset,counts:plan.counts})}
function journalStorage(journal:FieldsImportJournal):FieldStorageValue{return jsonStorage(journal,'journal')}
function receiptJournal(receiptResult:FieldStorageValue):FieldsImportJournal{const row=plain(receiptResult,'receipt.result');return Object.freeze({importId:boundedString(row.importId,'receipt.importId',128),version:boundedString(row.version,'receipt.version',64),planId:boundedString(row.planId,'receipt.planId',128),manifestHash:boundedString(row.manifestHash,'receipt.manifestHash',128),codeRegistryVersion:boundedString(row.codeRegistryVersion,'receipt.codeRegistryVersion',256),codeRegistryHash:boundedString(row.codeRegistryHash,'receipt.codeRegistryHash',128),staging:Object.freeze({hostSessionId:boundedString(plain(row.staging,'receipt.staging').hostSessionId,'receipt.staging.hostSessionId',512),visibility:'hiddenUntilPublish'}),scope:normalizeScope(row.scope as FieldsImportScope),authorizationPolicyVersion:boundedString(row.authorizationPolicyVersion,'receipt.authorizationPolicyVersion',256),state:boundedString(row.state,'receipt.state',32) as FieldsImportJournal['state'],nextSection:row.nextSection===null?null:boundedString(row.nextSection,'receipt.nextSection',32) as FieldsImportSection,nextOffset:Number(row.nextOffset)})}
function retainedPayloadBytes(value:unknown,field='import journal payload'):string{
  if(typeof value==='string')return value
  try{return JSON.stringify(value)}catch{fail('integrity',`${field} is not serializable`)}
}

export async function startFieldsImport(tx:FieldsTransaction,plan:FieldsImportPlan,staging:FieldsImportStaging,command:FieldsImportCommand,registry:FieldTypeRegistry,codeRegistry:CodeFieldsRegistrySnapshot,context:FieldsContext,onChange?:OnFieldsImportChange):Promise<FieldsImportJournal>{
  assertActiveFieldsTransaction(tx);await assertPlanIdentity(plan);const commandScope=validateCommand(command,true);if(!sameScope(commandScope,plan.scope)||command.expectedPlanId!==plan.planId||command.expectedManifestHash!==plan.manifestHash)fail('operation-conflict','start command identity differs from plan');if(staging.visibility!=='hiddenUntilPublish')fail('validation','staging visibility must be hiddenUntilPublish');const hostSessionId=importSessionId(staging.hostSessionId)
  const authorized=requireAuthorizedFieldsContext(context),policy=await authorizePlan(context,plan);if(policy!==plan.authorizationPolicyVersion)fail('access-denied','import scope is unavailable');await assertRuntimeBindings(tx,plan,registry,codeRegistry,false)
  const requestHash=await fieldsRequestHash({kind:'start',planId:plan.planId,manifestHash:plan.manifestHash,scope:plan.scope,staging:{hostSessionId,visibility:'hiddenUntilPublish'},registryVersion:registry.version,codeRegistryVersion:codeRegistry.version,codeRegistryHash:codeRegistry.canonicalHash,command})
  const receipt=await readFieldsReceipt(tx,command.operationId);if(receipt){assertReceiptReplay(receipt,{kind:'fields:import-start',context:authorized,requestHash});return receiptJournal(receipt.result)}
  await authorizeImportedDefinitions(tx,plan,codeRegistry.optionsPages,context)
  await assertRuntimeBindings(tx,plan,registry,codeRegistry,true)
  const existing=await execRows<Record<string,unknown>>(tx,sql`SELECT import_id FROM fields_import_journal WHERE host_session_id=${hostSessionId} LIMIT 1`);if(existing.length)fail('operation-conflict','staging session already exists')
  const importId=hostSessionId,nextSection=firstSection(plan),now=new Date().toISOString(),payload:PersistedImportPayload=Object.freeze({plan})
  try{await tx.execute(sql`INSERT INTO fields_import_journal (import_id,host_session_id,manifest_hash,plan_hash,state,version,next_section,next_offset,payload,created_at,updated_at) VALUES (${importId},${hostSessionId},${plan.manifestHash},${plan.planId},'planned',0,${nextSection},0,${JSON.stringify(payload)},${now},${now})`)}catch(error){if(isImportUniqueViolation(error))fail('operation-conflict','staging session already exists');throw error}
  const journal:FieldsImportJournal=Object.freeze({importId,version:'0',planId:plan.planId,manifestHash:plan.manifestHash,codeRegistryVersion:plan.codeRegistryVersion,codeRegistryHash:plan.codeRegistryHash,staging:Object.freeze({hostSessionId,visibility:'hiddenUntilPublish'}),scope:plan.scope,authorizationPolicyVersion:plan.authorizationPolicyVersion,state:nextSection?'planned':'staged',nextSection,nextOffset:0})
  if(!nextSection)await tx.execute(sql`UPDATE fields_import_journal SET state='staged' WHERE import_id=${importId}`)
  await emitImportEvent(tx,onChange,importEvent('started',command.operationId,journal,plan,authorized.actor.userId));await writeFieldsReceipt(tx,{operationId:command.operationId,kind:'fields:import-start',context:authorized,requestHash,result:journalStorage(journal)});return journal
}

function d1JsonValueEqual(left:SQLWrapper,right:SQLWrapper):SQLWrapper{
  return sql`(NOT EXISTS (SELECT fullkey,type,atom FROM json_tree(${left}) EXCEPT SELECT fullkey,type,atom FROM json_tree(${right})) AND NOT EXISTS (SELECT fullkey,type,atom FROM json_tree(${right}) EXCEPT SELECT fullkey,type,atom FROM json_tree(${left})))`
}
/** Rows of a table that have to be exactly these: which ones belong to it, what finds the row of an expected one, and what it looks like. */
interface D1Rows{readonly rows:readonly FieldStorageValue[];readonly table:SQL;readonly scope:SQL;readonly key:SQL;readonly row:SQL}
const ofExpected=(name:string):SQL=>sql.raw(`json_extract(expected.value, '$.${name}')`)
const amongD1=(values:readonly string[]):SQL=>sql`IN (SELECT value FROM json_each(${JSON.stringify(values)}))`
const d1Assertion=(predicate:SQL):SQL=>sql`SELECT CASE WHEN ${predicate} THEN 1 ELSE json_extract('not-json','$') END AS ok`
/**
 * Compares the numbers of rows, and each expected row with the one that has its key, so the work grows with the rows and not with their square.
 * `where` belongs into a statement of the batch, and `more` are further statements for what does not fit into it.
 */
function d1Unchanged(sets:readonly D1Rows[]):{readonly where:SQL;readonly more:readonly SQL[]}{
  const counts=sql.join(sets.map(({rows,table,scope})=>sql`(SELECT COUNT(*) FROM ${table} WHERE ${scope}) = ${sql.raw(String(rows.length))}`),sql` AND `)
  const parts=sets.flatMap(({rows,table,scope,key,row})=>byBytes(rows,D1_JSON_BYTES).map((part)=>{
    const json=JSON.stringify(part);if(d1ImportEncoder.encode(json).byteLength>D1_ROW_BYTES)fail('limit','a row of this site is too long to compare it on D1','valueCorpus')
    return sql`NOT EXISTS (SELECT 1 FROM json_each(${json}) AS expected WHERE NOT EXISTS (SELECT 1 FROM (SELECT ${row} AS value FROM ${table} WHERE ${key} AND ${scope}) AS actual
      WHERE actual.value = expected.value OR ${d1JsonValueEqual(sql`actual.value`,sql`expected.value`)}))`
  }))
  return parts.length<=sets.length?{where:sql.join([counts,...parts],sql` AND `),more:[]}:{where:counts,more:parts.map(d1Assertion)}
}
function d1CorpusRows(snapshot:FieldsValueCorpusSnapshot):readonly D1Rows[]{
  const ofTypes=sql`entity_type ${amongD1(snapshot.scope.entityTypes)}`,all=sql`TRUE`
  const definition=sql`json_object('active',json(CASE WHEN active THEN 'true' ELSE 'false' END),'canonicalHash',canonical_hash,'currentRevision',current_revision,'definition',json(definition),'hostSessionId',host_session_id,'key',key,'origin',origin,'shadowedDbVersion',shadowed_db_version,'version',version)`
  const current=(rows:readonly FieldStorageValue[],table:SQL):D1Rows=>({rows,table,scope:all,key:sql`key = ${ofExpected('key')}`,row:definition})
  const versions=(rows:readonly FieldStorageValue[],table:SQL,name:'groupKey'|'optionsKey'|'blockKey',column:SQL):D1Rows=>({rows,table,scope:all,key:sql`${column} = ${ofExpected(name)} AND revision = ${ofExpected('revision')}`,row:sql`json_object('canonicalHash',canonical_hash,'definition',json(definition),${sql.raw(`'${name}'`)},${column},'hostSessionId',host_session_id,'origin',origin,'revision',revision)`})
  return [
    {rows:snapshot.nodes,table:sql`field_value_nodes`,scope:sql`(${ofTypes} OR entity_type = 'options')`,key:sql`entity_type = ${ofExpected('entityType')} AND entity_id = ${ofExpected('entityId')} AND group_key = ${ofExpected('groupKey')} AND path = ${ofExpected('path')}`,row:sql`json_object('definitionRevision',definition_revision,'entityId',entity_id,'entityType',entity_type,'fieldKey',field_key,'groupKey',group_key,'hostSessionId',host_session_id,'isNull',json(CASE WHEN is_null THEN 'true' ELSE 'false' END),'nodeKind',node_kind,'ordinal',ordinal,'path',path,'valueBoolean',CASE WHEN value_boolean IS NULL THEN NULL ELSE json(CASE WHEN value_boolean THEN 'true' ELSE 'false' END) END,'valueDateTime',value_date_time,'valueJson',CASE WHEN value_json IS NULL THEN NULL ELSE json(value_json) END,'valueNumber',CAST(value_number AS TEXT),'valueRef',value_ref,'valueText',value_text)`},
    {rows:snapshot.documents,table:sql`field_block_documents`,scope:ofTypes,key:sql`entity_type = ${ofExpected('entityType')} AND entity_id = ${ofExpected('entityId')}`,row:sql`json_object('definitionVersions',json(definition_versions),'document',json(document),'entityId',entity_id,'entityType',entity_type,'hostSessionId',host_session_id,'version',version)`},
    {rows:snapshot.revisions,table:sql`field_revisions`,scope:ofTypes,key:sql`id = ${ofExpected('id')}`,row:sql`json_object('blockDocument',CASE WHEN block_document IS NULL THEN NULL ELSE json(block_document) END,'createdAt',created_at,'createdBy',created_by,'definitionVersions',json(definition_versions),'entityId',entity_id,'entityType',entity_type,'hostSessionId',host_session_id,'id',id,'kind',kind,'parentAutosaveId',parent_autosave_id,'parentRevisionId',parent_revision_id,'retentionClass',retention_class,'sourceVersion',CAST(source_version AS TEXT),'values',json("values"))`},
    current(snapshot.groups,sql`field_group_definitions`),versions(snapshot.groupVersions,sql`field_definition_versions`,'groupKey',sql`group_key`),
    current(snapshot.options,sql`field_options_definitions`),versions(snapshot.optionVersions,sql`field_options_definition_versions`,'optionsKey',sql`options_key`),
    current(snapshot.blocks,sql`field_block_definitions`),versions(snapshot.blockVersions,sql`field_block_definition_versions`,'blockKey',sql`block_key`),
  ]
}
async function d1ImportReplayGuard(db:FieldsImportD1PreparationDb,operationId:string,kind:string,scope:string,requestHash:string,expectedImportId:string,result:FieldsImportJournal):Promise<D1BatchItem>{
  const receiptRows=await execRows<{result:unknown}>(db,sql`SELECT result FROM fields_operation_receipts WHERE operation_id=${operationId} AND kind=${kind} AND principal_scope=${scope} AND request_hash=${requestHash} LIMIT 1`),receiptRow=receiptRows[0]
  if(!receiptRow)fail('integrity','committed import receipt evidence is unavailable')
  const receiptResultBytes=retainedPayloadBytes(receiptRow.result,'import receipt result')
  const retained=await readJournal(db,expectedImportId)
  if(!retained)fail('integrity','committed import receipt has no retained journal')
  await assertPlanIdentity(retained.payload.plan)
  if(String(retained.row.planHash)!==retained.journal.planId||String(retained.row.manifestHash)!==retained.journal.manifestHash||String(retained.row.hostSessionId)!==retained.journal.staging.hostSessionId||result.importId!==expectedImportId||retained.journal.importId!==result.importId||retained.journal.planId!==result.planId||retained.journal.manifestHash!==result.manifestHash||retained.journal.staging.hostSessionId!==result.staging.hostSessionId||retained.journal.codeRegistryVersion!==result.codeRegistryVersion||retained.journal.codeRegistryHash!==result.codeRegistryHash||retained.journal.authorizationPolicyVersion!==result.authorizationPolicyVersion||!sameScope(retained.journal.scope,result.scope)||retained.journal.state!==result.state||retained.journal.version!==result.version||retained.journal.nextSection!==result.nextSection||retained.journal.nextOffset!==result.nextOffset)fail('integrity','committed import receipt differs from retained journal identity or coordinate')
  const payloadBytes=retainedPayloadBytes(retained.row.payload),version=Number(retained.row.version),nextOffset=Number(retained.row.nextOffset??0)
  if(!Number.isSafeInteger(version)||version<0||!Number.isSafeInteger(nextOffset)||nextOffset<0)fail('integrity','retained import journal coordinate is invalid')
  const sectionPredicate=retained.row.nextSection===null?sql`next_section IS NULL`:sql`next_section=${String(retained.row.nextSection)}`
  const highWaterPredicate=retained.row.highWaterMark===null?sql`high_water_mark IS NULL`:sql`high_water_mark=${String(retained.row.highWaterMark)}`
  return db.prepare(sql`SELECT CASE WHEN
    EXISTS (SELECT 1 FROM fields_operation_receipts WHERE operation_id=${operationId} AND kind=${kind} AND principal_scope=${scope} AND request_hash=${requestHash} AND result=${receiptResultBytes})
    AND EXISTS (SELECT 1 FROM fields_import_journal WHERE import_id=${expectedImportId} AND host_session_id=${retained.journal.staging.hostSessionId} AND manifest_hash=${retained.journal.manifestHash} AND plan_hash=${retained.journal.planId} AND state=${retained.row.state} AND version=${version} AND ${sectionPredicate} AND next_offset=${nextOffset} AND ${highWaterPredicate} AND payload=${payloadBytes})
    THEN 1 ELSE json_extract('not-json','$') END AS ok`)
}

/** D1 start-import plan. The host appends its effects and commits the combined batch. */
export async function prepareStartFieldsImportD1(
  db:FieldsImportD1PreparationDb,
  plan:FieldsImportPlan,
  staging:FieldsImportStaging,
  command:FieldsImportCommand,
  registry:FieldTypeRegistry,
  codeRegistry:CodeFieldsRegistrySnapshot,
  context:FieldsContext,
):Promise<D1PreparedContribution<FieldsImportJournal>>{
  assertD1Scope(plan.scope)
  await assertPlanIdentity(plan)
  const commandScope=assertD1Scope(validateCommand(command,true))
  if(!sameScope(commandScope,plan.scope)||command.expectedPlanId!==plan.planId||command.expectedManifestHash!==plan.manifestHash)fail('operation-conflict','start command identity differs from plan')
  if(staging.visibility!=='hiddenUntilPublish')fail('validation','staging visibility must be hiddenUntilPublish')
  const hostSessionId=importSessionId(staging.hostSessionId)
  const authorized=requireAuthorizedFieldsContext(context),policy=await authorizePlan(context,plan)
  if(policy!==plan.authorizationPolicyVersion)fail('access-denied','import scope is unavailable')
  await assertRuntimeBindings(db,plan,registry,codeRegistry,false)
  const requestHash=await fieldsRequestHash({kind:'start',planId:plan.planId,manifestHash:plan.manifestHash,scope:plan.scope,staging:{hostSessionId,visibility:'hiddenUntilPublish'},registryVersion:registry.version,codeRegistryVersion:codeRegistry.version,codeRegistryHash:codeRegistry.canonicalHash,command})
  const scope=principalScope(authorized),receipt=await readFieldsReceipt(db,command.operationId)
  if(receipt){
    if(receipt.kind!=='fields:import-start'||receipt.principalScope!==scope||receipt.requestHash!==requestHash)fail('operation-conflict','operation id was already used with different input or scope')
    const result=receiptJournal(receipt.result)
    if(result.importId!==hostSessionId||result.planId!==plan.planId||result.manifestHash!==plan.manifestHash||!sameScope(result.scope,plan.scope))fail('operation-conflict','persisted start result differs from requested import')
    return Object.freeze({items:d1Items(await d1ImportReplayGuard(db,command.operationId,'fields:import-start',scope,requestHash,hostSessionId,result)),result})
  }
  await authorizeImportedDefinitions(db,plan,codeRegistry.optionsPages,context)
  const snapshot=await readValueCorpus(db,plan.scope)
  if(await hashValueCorpus(snapshot)!==plan.valueCorpusVersion)fail('stale-plan','destination value corpus changed since plan')
  const importId=hostSessionId,nextSection=firstSection(plan),state:FieldsImportJournal['state']=nextSection?'planned':'staged',now=new Date().toISOString()
  const result:FieldsImportJournal=Object.freeze({importId,version:'0',planId:plan.planId,manifestHash:plan.manifestHash,codeRegistryVersion:plan.codeRegistryVersion,codeRegistryHash:plan.codeRegistryHash,staging:Object.freeze({hostSessionId,visibility:'hiddenUntilPublish'}),scope:plan.scope,authorizationPolicyVersion:plan.authorizationPolicyVersion,state,nextSection,nextOffset:0})
  const stored=storedOnD1(plan),unchanged=d1Unchanged(d1CorpusRows(snapshot))
  const pending=db.prepare(sql`INSERT INTO fields_operation_receipts (operation_id,kind,principal_scope,request_hash,result,created_at) SELECT ${command.operationId},'fields:import-start',${scope},${requestHash},${JSON.stringify({pending:true})},${now} WHERE ${unchanged.where}`)
  const pendingGuard=db.prepare(d1AssertPreviousChanges(1))
  const journal=db.prepare(sql`INSERT INTO fields_import_journal (import_id,host_session_id,manifest_hash,plan_hash,state,version,next_section,next_offset,payload,created_at,updated_at) VALUES (${importId},${hostSessionId},${plan.manifestHash},${plan.planId},${state},0,${nextSection},0,${stored.json},${now},${now})`)
  const file=stored.file.map((payload,ordinal)=>db.prepare(sql`INSERT INTO fields_import_staging (host_session_id,section,ordinal,canonical_hash,payload,created_at) VALUES (${hostSessionId},${FILE_SECTION},${ordinal},${plan.planId},${payload},${now})`))
  const journalGuard=db.prepare(d1AssertPreviousChanges(1))
  const complete=db.prepare(sql`UPDATE fields_operation_receipts SET result=${JSON.stringify(result)} WHERE operation_id=${command.operationId} AND kind='fields:import-start' AND principal_scope=${scope} AND request_hash=${requestHash} AND json(result)=json(${JSON.stringify({pending:true})})`)
  const completeGuard=db.prepare(d1AssertPreviousChanges(1))
  return boundedD1Contribution(d1Items(pending,pendingGuard,...unchanged.more.map((statement)=>db.prepare(statement)),journal,journalGuard,...file,complete,completeGuard),result)
}

function snapshotStorage(value:unknown,field='snapshot'):FieldStorageValue{
  let normalized:unknown
  try{normalized=JSON.parse(JSON.stringify(value)) as unknown}catch{fail('integrity',`${field} is not serializable`)}
  return jsonStorage(normalized,field)
}
function mappedRevision(plan:FieldsImportPlan,kind:'grouprev'|'blockrev',key:string,sourceRevision:number):number{
  const revision=Number(plan.mappings[mappingKey(kind,`${key}@${sourceRevision}`)])
  if(!Number.isSafeInteger(revision)||revision<1)fail('stale-plan',`missing ${kind} mapping for ${key}@${sourceRevision}`)
  return revision
}
function mappedOptionsRevision(plan:FieldsImportPlan,key:string):number{
  const revision=Number(plan.mappings[mappingKey('optionsrev',key)])
  if(!Number.isSafeInteger(revision)||revision<1)fail('stale-plan',`missing options revision mapping for ${key}`)
  return revision
}
function mappedRevisionId(plan:FieldsImportPlan,key:string):string{
  const id=plan.mappings[mappingKey('revision',key)]
  if(!id)fail('stale-plan',`missing revision id mapping for ${key}`)
  return id
}
async function currentGroupSourceRevision(plan:FieldsImportPlan,group:FieldGroup):Promise<number>{
  const hash=await canonicalFieldGroupHash(group),version=plan.manifest.definitions.versions.filter((item)=>item.groupKey===group.key&&item.canonicalHash===hash).sort((a,b)=>b.revision-a.revision)[0]
  if(!version)fail('integrity',`group ${group.key} current version mapping is missing`)
  return version.revision
}
async function currentBlockSourceRevision(plan:FieldsImportPlan,block:FieldBlockDefinition):Promise<number>{
  const hash=await fieldsRequestHash(block),version=plan.manifest.definitions.blockVersions.filter((item)=>item.blockKey===block.key&&item.canonicalHash===hash).sort((a,b)=>b.revision-a.revision)[0]
  if(!version)fail('integrity',`block ${block.key} current version mapping is missing`)
  return version.revision
}

function destinationDefinitionVersions(plan:FieldsImportPlan,versions:Readonly<Record<string,number>>):Readonly<Record<string,number>>{
  const out:Record<string,number>={}
  for(const [identity,sourceRevision] of Object.entries(versions)){
    if(identity.startsWith('block:'))out[identity]=mappedRevision(plan,'blockrev',identity.slice(6),sourceRevision)
    else{const key=identity.startsWith('group:')?identity.slice(6):identity;out[identity]=mappedRevision(plan,'grouprev',key,sourceRevision)}
  }
  return Object.freeze(out)
}
function remapBlockPins(plan:FieldsImportPlan,document:BlockDocument):BlockDocument{
  const walk=(nodes:BlockDocument['roots']):BlockDocument['roots']=>Object.freeze(nodes.map((node)=>{
    if(node.kind==='reusable')return node
    return Object.freeze({...node,blockDefinitionRevision:mappedRevision(plan,'blockrev',node.type,node.blockDefinitionRevision),fieldGroups:Object.freeze(node.fieldGroups.map((group)=>Object.freeze({...group,definitionRevision:mappedRevision(plan,'grouprev',group.groupKey,group.definitionRevision)}))),...(node.children?{children:walk(node.children)}:{})})
  }))
  return Object.freeze({version:1,roots:walk(document.roots)})
}
function remapBlockDefinition(plan:FieldsImportPlan,definition:FieldBlockDefinition):FieldBlockDefinition{
  return definition.template?Object.freeze({...definition,template:remapBlockPins(plan,{version:1,roots:definition.template}).roots}):definition
}
function stripSensitiveFields(fields:readonly AnyFieldDefinition[]):readonly AnyFieldDefinition[]{
  const output:AnyFieldDefinition[]=[]
  for(const field of fields){
    if(field.type==='password'||field.type==='clone')continue
    if(field.type==='group'||field.type==='repeater')output.push(Object.freeze({...field,settings:Object.freeze({...field.settings,fields:stripSensitiveFields((field.settings as {fields:readonly AnyFieldDefinition[]}).fields)})}) as AnyFieldDefinition)
    else if(field.type==='flexible')output.push(Object.freeze({...field,settings:Object.freeze({...field.settings,layouts:Object.freeze((field.settings as {layouts:readonly {key:string;name:string;label:string;fields:readonly AnyFieldDefinition[]}[]}).layouts.map((layout)=>Object.freeze({...layout,fields:stripSensitiveFields(layout.fields)})))})}) as AnyFieldDefinition)
    else output.push(field)
  }
  return Object.freeze(output)
}
function importWritableGroup(group:FieldGroup):FieldGroup{return Object.freeze({...group,fields:stripSensitiveFields(group.fields)})}
const DOCUMENTS_BEFORE=sql`SELECT entity_type AS "entityType",entity_id AS "entityId",version,document,definition_versions AS "definitionVersions",parent_revision_id AS "parentRevisionId",host_session_id AS "hostSessionId",updated_by AS "updatedBy",updated_at AS "updatedAt" FROM field_block_documents`
const NODES_BEFORE=sql`SELECT node_id AS "nodeId",entity_type AS "entityType",entity_id AS "entityId",group_key AS "groupKey",definition_revision AS "definitionRevision",field_key AS "fieldKey",path,parent_node_id AS "parentNodeId",row_id AS "rowId",layout_key AS "layoutKey",node_kind AS "nodeKind",ordinal,is_null AS "isNull",value_text AS "valueText",value_number AS "valueNumber",value_boolean AS "valueBoolean",value_date_time AS "valueDateTime",value_ref AS "valueRef",value_json AS "valueJson",legacy_source_ids AS "legacySourceIds",legacy_source_hash AS "legacySourceHash",host_session_id AS "hostSessionId",created_at AS "createdAt",updated_at AS "updatedAt" FROM field_value_nodes`
/** What records have now, read together when an import goes through all of them. */
type RecordsBefore={readonly nodes:ReadonlyMap<string,readonly CorpusRow[]>;readonly documents:ReadonlyMap<string,CorpusRow>}
async function readRecordsBefore(db:FieldsReader,scope:FieldsImportScope):Promise<RecordsBefore>{
  const ofTypes=sql`entity_type IN (${sql.join(scope.entityTypes.map((type)=>sql`${type}`),sql`, `)})`,nodes=new Map<string,CorpusRow[]>(),at=(row:CorpusRow)=>`${row.entityType}:${row.entityId}`
  for(const row of await execRows<CorpusRow>(db,sql`${NODES_BEFORE} WHERE ${ofTypes} OR entity_type='options' ORDER BY group_key,path`)){const list=nodes.get(at(row));if(list)list.push(row);else nodes.set(at(row),[row])}
  return {nodes,documents:new Map((await execRows<CorpusRow>(db,sql`${DOCUMENTS_BEFORE} WHERE ${ofTypes}`)).map((row)=>[at(row),row]))}
}
async function nodeBeforeImage(tx:FieldsReader,refValue:EntityRef,groups:readonly string[],records?:RecordsBefore):Promise<FieldStorageValue>{
  if(groups.length===0)return Object.freeze([])
  if(records)return snapshotStorage((records.nodes.get(sourceKey(refValue))??[]).filter(({groupKey})=>groups.includes(String(groupKey))),'before.nodes')
  const rows=await execRows<Record<string,unknown>>(tx,sql`${NODES_BEFORE} WHERE entity_type=${refValue.entityType} AND entity_id=${refValue.entityId} AND group_key IN (${sql.join(groups.map((group)=>sql`${group}`),sql`, `)}) ORDER BY group_key,path`)
  return snapshotStorage(rows,'before.nodes')
}

type GroupBeforeImages = {
  groups: ReadonlyMap<string, CorpusRow>
  versions: ReadonlyMap<string, CorpusRow>
}

async function prepareDefinitionStagedItem(tx:FieldsReader,plan:FieldsImportPlan,item:{kind:string;data:unknown;key:string},groupEvidence?:GroupBeforeImages):Promise<StagedItem|null>{
  if(item.kind==='groupVersion'){
    const data=item.data as FieldDefinitionVersionExport,destRevision=mappedRevision(plan,'grouprev',data.groupKey,data.revision)
    const before = groupEvidence
      ? groupEvidence.versions.get(`${data.groupKey}@${destRevision}`) ?? null
      : (await execRows<CorpusRow>(tx,sql`SELECT group_key AS "groupKey",revision,canonical_hash AS "canonicalHash",definition,origin,host_session_id AS "hostSessionId",created_at AS "createdAt" FROM field_definition_versions WHERE group_key=${data.groupKey} AND revision=${destRevision} LIMIT 1`))[0] ?? null
    if(before&&String(before.canonicalHash)!==data.canonicalHash)fail('stale-plan',`destination definition revision ${data.groupKey}@${destRevision} changed`)
    return Object.freeze({kind:item.kind,action:before?'skip':'apply',after:snapshotStorage({...data,revision:destRevision},'staged.groupVersion'),before:before?snapshotStorage(before):null})
  }
  if(item.kind==='groupCurrent'){
    const data=item.data as FieldGroup,sourceRevision=await currentGroupSourceRevision(plan,data),destRevision=mappedRevision(plan,'grouprev',data.key,sourceRevision)
    const before = groupEvidence
      ? groupEvidence.groups.get(data.key) ?? null
      : (await execRows<CorpusRow>(tx,sql`SELECT key,origin,version,active,current_revision AS "currentRevision",canonical_hash AS "canonicalHash",definition,shadowed_db_version AS "shadowedDbVersion",host_session_id AS "hostSessionId",created_at AS "createdAt",updated_at AS "updatedAt" FROM field_group_definitions WHERE key=${data.key} LIMIT 1`))[0] ?? null
    const kept=plan.policy!=='replaceMapped'&&before!==null,same=kept&&String(before?.canonicalHash)===await canonicalFieldGroupHash(data)&&Boolean(before?.active)===data.active
    const action:StagedItem['action']=same&&destRevision<=Number(before?.currentRevision)?'skip':codeCollision(plan,'group',data.key)?'shadow':kept&&!same?'skip':'apply'
    return Object.freeze({kind:item.kind,action,after:snapshotStorage({definition:data,currentRevision:destRevision},'staged.groupCurrent'),before:before?snapshotStorage(before):null})
  }
  if(item.kind==='optionsPage'){
    const data=item.data as OptionsPageDefinition,destRevision=mappedOptionsRevision(plan,data.key)
    const current=await execRows<Record<string,unknown>>(tx,sql`SELECT key,origin,version,active,current_revision AS "currentRevision",canonical_hash AS "canonicalHash",definition,shadowed_db_version AS "shadowedDbVersion",host_session_id AS "hostSessionId",created_at AS "createdAt",updated_at AS "updatedAt" FROM field_options_definitions WHERE key=${data.key} LIMIT 1`)
    const version=await execRows<Record<string,unknown>>(tx,sql`SELECT options_key AS "optionsKey",revision,canonical_hash AS "canonicalHash",definition,origin,host_session_id AS "hostSessionId",created_at AS "createdAt" FROM field_options_definition_versions WHERE options_key=${data.key} AND revision=${destRevision} LIMIT 1`)
    const action:StagedItem['action']=Number(current[0]?.currentRevision)===destRevision?'skip':codeCollision(plan,'options',data.key)?'shadow':'apply'
    return Object.freeze({kind:item.kind,action,after:snapshotStorage({definition:data,currentRevision:destRevision},'staged.optionsPage'),before:snapshotStorage({current:current[0]??null,version:version[0]??null})})
  }
  if(item.kind==='blockVersion'){
    const data=item.data as FieldBlockDefinitionVersionExport,destRevision=mappedRevision(plan,'blockrev',data.blockKey,data.revision),definition=remapBlockDefinition(plan,data.definition),canonicalHash=await fieldsRequestHash(definition)
    const beforeRows=await execRows<Record<string,unknown>>(tx,sql`SELECT block_key AS "blockKey",revision,canonical_hash AS "canonicalHash",definition,origin,host_session_id AS "hostSessionId",created_at AS "createdAt" FROM field_block_definition_versions WHERE block_key=${data.blockKey} AND revision=${destRevision} LIMIT 1`),before=beforeRows[0]??null
    if(before&&String(before.canonicalHash)!==canonicalHash)fail('stale-plan',`destination block revision ${data.blockKey}@${destRevision} changed`)
    return Object.freeze({kind:item.kind,action:before?'skip':'apply',after:snapshotStorage({...data,revision:destRevision,canonicalHash,definition},'staged.blockVersion'),before:before?snapshotStorage(before):null})
  }
  if(item.kind==='blockCurrent'){
    const data=item.data as FieldBlockDefinition,sourceRevision=await currentBlockSourceRevision(plan,data),destRevision=mappedRevision(plan,'blockrev',data.key,sourceRevision),definition=remapBlockDefinition(plan,data)
    const beforeRows=await execRows<Record<string,unknown>>(tx,sql`SELECT key,origin,version,active,current_revision AS "currentRevision",canonical_hash AS "canonicalHash",definition,shadowed_db_version AS "shadowedDbVersion",host_session_id AS "hostSessionId",created_at AS "createdAt",updated_at AS "updatedAt" FROM field_block_definitions WHERE key=${data.key} LIMIT 1`),before=beforeRows[0]??null
    const kept=plan.policy!=='replaceMapped'&&before!==null,same=kept&&String(before?.canonicalHash)===await fieldsRequestHash(definition)&&Boolean(before?.active)
    const action:StagedItem['action']=same&&destRevision<=Number(before?.currentRevision)?'skip':codeCollision(plan,'block',data.key)?'shadow':kept&&!same?'skip':'apply'
    return Object.freeze({kind:item.kind,action,after:snapshotStorage({definition,currentRevision:destRevision},'staged.blockCurrent'),before:before?snapshotStorage(before):null})
  }
  return null
}

async function prepareDataStagedItem(tx:FieldsReader,plan:FieldsImportPlan,item:{kind:string;data:unknown;key:string},records?:RecordsBefore):Promise<StagedItem>{
  if(item.kind==='entity'){
    const data=item.data as NonNullable<FieldsExportManifest['entities']>[number],before=await nodeBeforeImage(tx,data.sourceRef,Object.keys(data.values),records)
    const action:StagedItem['action']=plan.policy==='preserveDestination'&&Array.isArray(before)&&before.length?'skip':'apply'
    return Object.freeze({kind:item.kind,action,after:snapshotStorage(data,'staged.entity'),before})
  }
  if(item.kind==='revision'){
    const data=item.data as FieldsRevisionExport,destId=mappedRevisionId(plan,data.sourceRevisionKey)
    const before=await execRows<Record<string,unknown>>(tx,sql`SELECT id,entity_type AS "entityType",entity_id AS "entityId",parent_revision_id AS "parentRevisionId",parent_autosave_id AS "parentAutosaveId",kind,retention_class AS "retentionClass",definition_versions AS "definitionVersions","values" AS "values",block_document AS "blockDocument",created_at AS "createdAt",created_by AS "createdBy",source_version AS "sourceVersion",host_session_id AS "hostSessionId" FROM field_revisions WHERE id=${destId} LIMIT 1`)
    if(before.length&&plan.policy!=='preserveDestination')fail('stale-plan',`destination revision ${destId} already exists`)
    return Object.freeze({kind:item.kind,action:before.length?'skip':'apply',after:snapshotStorage({...data,destinationRevisionId:destId},'staged.revision'),before:before.length?snapshotStorage(before[0]):null})
  }
  if(item.kind==='optionsValues'){
    const data=item.data as NonNullable<FieldsExportManifest['options']>[number],before=await nodeBeforeImage(tx,{entityType:'options',entityId:data.pageKey},Object.keys(data.values),records)
    const action:StagedItem['action']=plan.policy==='preserveDestination'&&Array.isArray(before)&&before.length?'skip':'apply'
    return Object.freeze({kind:item.kind,action,after:snapshotStorage(data,'staged.optionsValues'),before})
  }
  const data=item.data as NonNullable<FieldsExportManifest['blockDocuments']>[number]
  const known=records?.documents.get(sourceKey(data.sourceRef)),beforeRows=records?known?[known]:[]:await execRows<Record<string,unknown>>(tx,sql`${DOCUMENTS_BEFORE} WHERE entity_type=${data.sourceRef.entityType} AND entity_id=${data.sourceRef.entityId} LIMIT 1`)
  const action:StagedItem['action']=plan.policy==='preserveDestination'&&beforeRows.length?'skip':'apply'
  return Object.freeze({kind:'blockDocument',action,after:snapshotStorage(data,'staged.blockDocument'),before:beforeRows.length?snapshotStorage(beforeRows[0]):null})
}
async function prepareStagedItem(tx:FieldsReader,plan:FieldsImportPlan,section:FieldsImportSection,item:{kind:string;data:unknown;key:string},groupEvidence?:GroupBeforeImages,records?:RecordsBefore):Promise<StagedItem>{
  const definition=await prepareDefinitionStagedItem(tx,plan,item,groupEvidence)
  if(definition)return definition
  if(!['entities','revisions','options','blockDocuments'].includes(section))fail('integrity',`unsupported staged section ${section}`)
  return prepareDataStagedItem(tx,plan,item,records)
}

async function casJournal(tx:FieldsTransaction,current:{row:ImportJournalRow;journal:FieldsImportJournal},command:FieldsImportCommand,next:{state:FieldsImportJournal['state'];section:FieldsImportSection|null;offset:number}):Promise<number>{
  const expectedVersion=commandVersion(command.expectedJournalVersion,'command.expectedJournalVersion')
  if(expectedVersion===null||command.expectedOffset===null)fail('validation','continuation requires complete journal coordinates')
  if(current.journal.version!==command.expectedJournalVersion||current.journal.nextSection!==command.expectedSection||current.journal.nextOffset!==command.expectedOffset)fail('stale-journal','import journal coordinate changed')
  const sectionPredicate=command.expectedSection===null?sql`next_section IS NULL`:sql`next_section=${command.expectedSection}`
  const payloadBytes=retainedPayloadBytes(current.row.payload)
  const rows=await execRows<Record<string,unknown>>(tx,sql`UPDATE fields_import_journal SET version=version+1,state=${next.state},next_section=${next.section},next_offset=${next.offset},updated_at=${new Date().toISOString()} WHERE import_id=${current.journal.importId} AND version=${expectedVersion} AND ${sectionPredicate} AND next_offset=${command.expectedOffset} AND payload=${payloadBytes} RETURNING version`)
  if(rows.length!==1)fail('stale-journal','import journal coordinate changed')
  return Number(rows[0]!.version)
}

export async function resumeFieldsImport(
  tx:FieldsTransaction,
  importId:string,
  batchSize:number,
  command:FieldsImportCommand,
  registry:FieldTypeRegistry,
  codeRegistry:CodeFieldsRegistrySnapshot,
  context:FieldsContext,
  onChange?:OnFieldsImportChange,
):Promise<FieldsImportJournal>{
  assertActiveFieldsTransaction(tx)
  boundedString(importId,'importId',128)
  if(!Number.isSafeInteger(batchSize)||batchSize<1||batchSize>500)fail('validation','batchSize must be between 1 and 500')
  const scope=validateCommand(command,false),authorized=requireAuthorizedFieldsContext(context),scopePolicy=await assertScopeAuthorized(context,scope)
  const requestHash=await fieldsRequestHash({kind:'resume',importId,batchSize,command,registryVersion:registry.version,codeRegistryVersion:codeRegistry.version,codeRegistryHash:codeRegistry.canonicalHash})
  const receipt=await readFieldsReceipt(tx,command.operationId)
  if(receipt){assertReceiptReplay(receipt,{kind:'fields:import-resume',context:authorized,requestHash});return receiptJournal(receipt.result)}

  const current=await readJournal(tx,importId)
  if(!current)fail('access-denied','import session is unavailable')
  const plan=current.payload.plan
  await assertPlanIdentity(plan)
  if(!sameScope(scope,plan.scope)||command.expectedPlanId!==plan.planId||command.expectedManifestHash!==plan.manifestHash)fail('operation-conflict','resume command identity differs from import plan')
  if(scopePolicy!==plan.authorizationPolicyVersion)fail('access-denied','import session is unavailable')
  if(current.journal.state!=='planned'&&current.journal.state!=='applying')fail('stale-journal','import is not resumable')
  const policy=await authorizePlan(context,plan)
  if(policy!==plan.authorizationPolicyVersion)fail('access-denied','import session is unavailable')
  await assertRuntimeBindings(tx,plan,registry,codeRegistry,true)

  const section=current.journal.nextSection
  if(!section)fail('stale-journal','import has no remaining section')
  const items=sectionItems(plan,section),offset=current.journal.nextOffset
  if(offset<0||offset>=items.length)fail('integrity','journal offset is outside section')
  const end=Math.min(items.length,offset+batchSize),batch=items.slice(offset,end),sectionIndex=SECTIONS.indexOf(section)
  let nextSection:FieldsImportSection|null=section,nextOffset=end
  if(end>=items.length){nextSection=firstSection(plan,sectionIndex+1);nextOffset=0}
  const nextState:FieldsImportJournal['state']=nextSection?'applying':'staged'

  const nextVersion=await casJournal(tx,current,command,{state:nextState,section:nextSection,offset:nextOffset}),blocks=blocksOfImport(tx,plan,codeRegistry)
  for(let index=0;index<batch.length;index++){
    const ordinal=offset+index,raw=await prepareStagedItem(tx,plan,section,batch[index]!),prepared=await normalizeStagedForPublish(tx,plan,raw,registry,blocks,context),payload=snapshotStorage(prepared,'staged.item'),canonicalHash=await fieldsRequestHash(payload)
    await tx.execute(sql`INSERT INTO fields_import_staging (host_session_id,section,ordinal,canonical_hash,payload,created_at) VALUES (${current.journal.staging.hostSessionId},${section},${ordinal},${canonicalHash},${JSON.stringify(payload)},${new Date().toISOString()})`)
  }
  const journal:FieldsImportJournal=Object.freeze({...current.journal,version:String(nextVersion),state:nextState,nextSection,nextOffset})
  await emitImportEvent(tx,onChange,importEvent('batchStaged',command.operationId,journal,plan,authorized.actor.userId))
  await writeFieldsReceipt(tx,{operationId:command.operationId,kind:'fields:import-resume',context:authorized,requestHash,result:journalStorage(journal)})
  return journal
}

async function readVerifiedStagingPrefix(db:FieldsReader,journal:FieldsImportJournal,plan:FieldsImportPlan,observedRows?:readonly StagingRow[]):Promise<readonly FieldStorageValue[]>{
  const rows=observedRows??await execRows<StagingRow>(db,sql`SELECT section,ordinal,canonical_hash AS "canonicalHash",payload FROM fields_import_staging WHERE host_session_id=${journal.staging.hostSessionId} AND section<>${FILE_SECTION} ORDER BY section,ordinal`)
  const expected=new Map<FieldsImportSection,number>()
  const currentIndex=journal.nextSection===null?SECTIONS.length:SECTIONS.indexOf(journal.nextSection)
  if(currentIndex<0)fail('integrity','journal section is invalid')
  for(const [index,section] of SECTIONS.entries())expected.set(section,index<currentIndex?sectionItems(plan,section).length:index===currentIndex?journal.nextOffset:0)
  const seen=new Set<string>(),counts=new Map<FieldsImportSection,number>(),identities:FieldStorageValue[]=[]
  for(const row of rows){
    if(!SECTIONS.includes(row.section as FieldsImportSection))fail('integrity','staging contains unknown section')
    const section=row.section as FieldsImportSection,ordinal=Number(row.ordinal),limit=expected.get(section)!
    if(!Number.isSafeInteger(ordinal)||ordinal<0||ordinal>=limit)fail('integrity','staging ordinal is outside the journal coordinate')
    const identity=`${section}:${ordinal}`
    if(seen.has(identity))fail('integrity','staging contains duplicate ordinal')
    seen.add(identity)
    const item=parseStagedItem(row.payload),canonicalHash=await fieldsRequestHash(snapshotStorage(item,'staged.item'))
    if(canonicalHash!==String(row.canonicalHash))fail('integrity','staging payload hash mismatch')
    counts.set(section,(counts.get(section)??0)+1)
    identities.push(Object.freeze({section,ordinal,canonicalHash}))
  }
  for(const section of SECTIONS)if((counts.get(section)??0)!==expected.get(section))fail('integrity',`staging section ${section} is not contiguous with the journal`)
  return Object.freeze(identities)
}
/** What is staged. Its hash was compared when it was read, so the long part does not have to be sent again. */
const d1StagedRows=(journal:Pick<FieldsImportJournal,'staging'>,identities:readonly FieldStorageValue[]):D1Rows=>{
  const mine=sql`host_session_id = ${journal.staging.hostSessionId}`
  return {rows:identities,table:sql`fields_import_staging`,scope:sql`${mine} AND section <> '${sql.raw(FILE_SECTION)}'`,key:sql`${mine} AND section = ${ofExpected('section')} AND ordinal = ${ofExpected('ordinal')}`,row:sql`json_object('canonicalHash',canonical_hash,'ordinal',ordinal,'section',section)`}
}

type StageInsert = { readonly json: string; readonly count: number } | { readonly row: readonly [ordinal: number, canonicalHash: string, payload: string]; readonly count: 1 }
function stageInsertChunks(rows: readonly { ordinal: number; payload: FieldStorageValue; canonicalHash: string }[]): readonly StageInsert[] {
  const chunks: StageInsert[] = []
  for (const part of byBytes(rows.map(({ ordinal, canonicalHash, payload }) => [ordinal, canonicalHash, JSON.stringify(payload)] as const), D1_JSON_BYTES)) {
    const [row] = part
    if (part.length > 1 || bytesOf(row) <= D1_JSON_BYTES) chunks.push({ json: JSON.stringify(part), count: part.length })
    else if (d1ImportEncoder.encode(row![2]).byteLength > D1_ROW_BYTES) fail('limit', 'an item of the file is too long for a row of D1', 'staging.payload')
    else chunks.push({ row: row!, count: 1 })
  }
  return chunks
}

/** D1 resume-import plan. The host appends its effects and commits the combined batch. */
export async function prepareResumeFieldsImportD1(
  db:FieldsImportD1PreparationDb,
  importId:string,
  batchSize:number,
  command:FieldsImportCommand,
  registry:FieldTypeRegistry,
  codeRegistry:CodeFieldsRegistrySnapshot,
  context:FieldsContext,
):Promise<D1PreparedContribution<FieldsImportJournal>>{
  boundedString(importId,'importId',128)
  if(!Number.isSafeInteger(batchSize)||batchSize<1||batchSize>500)fail('validation','batchSize must be between 1 and 500')
  const scopeInput=assertD1Scope(validateCommand(command,false)),authorized=requireAuthorizedFieldsContext(context),scopePolicy=await assertScopeAuthorized(context,scopeInput)
  const requestHash=await fieldsRequestHash({kind:'resume',importId,batchSize,command,registryVersion:registry.version,codeRegistryVersion:codeRegistry.version,codeRegistryHash:codeRegistry.canonicalHash})
  const principal=principalScope(authorized),receipt=await readFieldsReceipt(db,command.operationId)
  if(receipt){
    if(receipt.kind!=='fields:import-resume'||receipt.principalScope!==principal||receipt.requestHash!==requestHash)fail('operation-conflict','operation id was already used with different input or scope')
    const result=receiptJournal(receipt.result)
    if(result.importId!==importId||result.planId!==command.expectedPlanId||result.manifestHash!==command.expectedManifestHash||!sameScope(result.scope,scopeInput))fail('operation-conflict','persisted resume result differs from requested import')
    return Object.freeze({items:d1Items(await d1ImportReplayGuard(db,command.operationId,'fields:import-resume',principal,requestHash,importId,result)),result})
  }
  const current=await readJournal(db,importId)
  if(!current)fail('access-denied','import session is unavailable')
  const plan=current.payload.plan
  await assertPlanIdentity(plan)
  if(!sameScope(scopeInput,plan.scope)||command.expectedPlanId!==plan.planId||command.expectedManifestHash!==plan.manifestHash)fail('operation-conflict','resume command identity differs from import plan')
  if(scopePolicy!==plan.authorizationPolicyVersion)fail('access-denied','import session is unavailable')
  if(current.journal.state!=='planned'&&current.journal.state!=='applying')fail('stale-journal','import is not resumable')
  const policy=await authorizePlan(context,plan)
  if(policy!==plan.authorizationPolicyVersion)fail('access-denied','import session is unavailable')
  await assertRuntimeBindings(db,plan,registry,codeRegistry,false)
  const expectedVersion=commandVersion(command.expectedJournalVersion,'command.expectedJournalVersion')
  if(expectedVersion===null||command.expectedOffset===null)fail('validation','continuation requires complete journal coordinates')
  if(current.journal.version!==command.expectedJournalVersion||current.journal.nextSection!==command.expectedSection||current.journal.nextOffset!==command.expectedOffset)fail('stale-journal','import journal coordinate changed')
  const section=current.journal.nextSection
  if(!section)fail('stale-journal','import has no remaining section')
  const items=sectionItems(plan,section),offset=current.journal.nextOffset
  if(offset<0||offset>=items.length)fail('integrity','journal offset is outside section')
  const end=Math.min(items.length,offset+batchSize),batch=items.slice(offset,end),sectionIndex=SECTIONS.indexOf(section)
  let nextSection:FieldsImportSection|null=section,nextOffset=end
  if(end>=items.length){nextSection=firstSection(plan,sectionIndex+1);nextOffset=0}
  const nextState:FieldsImportJournal['state']=nextSection?'applying':'staged',nextVersion=expectedVersion+1
  const result:FieldsImportJournal=Object.freeze({...current.journal,version:String(nextVersion),state:nextState,nextSection,nextOffset})
  const corpusRows = await readValueCorpusRows(db, plan.scope, true)
  const corpus = canonicalValueCorpus(plan.scope, corpusRows)
  if(await hashValueCorpus(corpus)!==plan.valueCorpusVersion)fail('stale-plan','destination value corpus changed since plan')
  const groupEvidence: GroupBeforeImages | undefined = section === 'definitions' ? {
    groups: new Map(corpusRows.groups.map(row => [String(row.key), row])),
    versions: new Map(corpusRows.groupVersions.map(row => [`${row.groupKey}@${row.revision}`, row])),
  } : undefined
  const blocks=blocksOfImport(db,plan,codeRegistry),prefix=await readVerifiedStagingPrefix(db,current.journal,plan),prepared=[] as {ordinal:number;payload:FieldStorageValue;canonicalHash:string}[]
  for(let index=0;index<batch.length;index++){const ordinal=offset+index,raw=await prepareStagedItem(db,plan,section,batch[index]!,groupEvidence),item=await normalizeStagedForPublish(db,plan,raw,registry,blocks,context),payload=snapshotStorage(item,'staged.item');prepared.push({ordinal,payload,canonicalHash:await fieldsRequestHash(payload)})}
  const unchanged=d1Unchanged([...d1CorpusRows(corpus),d1StagedRows(current.journal,prefix)])
  const chunks = stageInsertChunks(prepared)
  const now=new Date().toISOString(),sectionPredicate=command.expectedSection===null?sql`next_section IS NULL`:sql`next_section=${command.expectedSection}`,payloadBytes=retainedPayloadBytes(current.row.payload)
  const pending=db.prepare(sql`INSERT INTO fields_operation_receipts (operation_id,kind,principal_scope,request_hash,result,created_at) SELECT ${command.operationId},'fields:import-resume',${principal},${requestHash},${JSON.stringify({pending:true})},${now} WHERE ${unchanged.where}`)
  const pendingGuard=db.prepare(d1AssertPreviousChanges(1))
  const journal=db.prepare(sql`UPDATE fields_import_journal SET version=version+1,state=${nextState},next_section=${nextSection},next_offset=${nextOffset},updated_at=${now} WHERE import_id=${importId} AND host_session_id=${current.journal.staging.hostSessionId} AND version=${expectedVersion} AND state=${current.journal.state} AND ${sectionPredicate} AND next_offset=${command.expectedOffset} AND plan_hash=${plan.planId} AND manifest_hash=${plan.manifestHash} AND payload=${payloadBytes}`)
  const journalGuard=db.prepare(d1AssertPreviousChanges(1)),stagingItems:D1BatchItem[]=[]
  for (const chunk of chunks) {
    const into = sql`INSERT INTO fields_import_staging (host_session_id, section, ordinal, canonical_hash, payload, created_at)`, session = current.journal.staging.hostSessionId
    stagingItems.push(db.prepare('row' in chunk ? sql`${into} VALUES (${session}, ${section}, ${chunk.row[0]}, ${chunk.row[1]}, ${chunk.row[2]}, ${now})`
      : sql`${into} SELECT ${session}, ${section}, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), ${now} FROM json_each(${chunk.json})`),
    db.prepare(d1AssertPreviousChanges(chunk.count)))
  }
  const complete=db.prepare(sql`UPDATE fields_operation_receipts SET result=${JSON.stringify(result)} WHERE operation_id=${command.operationId} AND kind='fields:import-resume' AND principal_scope=${principal} AND request_hash=${requestHash} AND json(result)=json(${JSON.stringify({pending:true})})`)
  const completeGuard=db.prepare(d1AssertPreviousChanges(1))
  return boundedD1Contribution(d1Items(pending,pendingGuard,...unchanged.more.map((statement)=>db.prepare(statement)),journal,journalGuard,...stagingItems,complete,completeGuard),result)
}

interface StagingRow extends Record<string,unknown>{section:string;ordinal:number|string;canonicalHash:string;payload:unknown}
function parseStagedItem(value:unknown):StagedItem{
  const raw=typeof value==='string'?(()=>{try{return JSON.parse(value) as unknown}catch{fail('integrity','staged payload is invalid JSON')}})():value,row=plain(raw,'staged.payload')
  if(typeof row.kind!=='string'||!['apply','skip','shadow'].includes(String(row.action)))fail('integrity','staged payload has invalid action')
  return Object.freeze({kind:row.kind,action:row.action as StagedItem['action'],after:jsonStorage(row.after,'staged.after'),before:row.before===null?null:jsonStorage(row.before,'staged.before')})
}
async function readVerifiedStaging(tx:FieldsReader,journal:FieldsImportJournal,plan:FieldsImportPlan,observedRows?:readonly StagingRow[]):Promise<readonly {section:FieldsImportSection;ordinal:number;item:StagedItem}[]>{
  const rows=observedRows??await execRows<StagingRow>(tx,sql`SELECT section,ordinal,canonical_hash AS "canonicalHash",payload FROM fields_import_staging WHERE host_session_id=${journal.staging.hostSessionId} AND section<>${FILE_SECTION} ORDER BY section,ordinal`),output:{section:FieldsImportSection;ordinal:number;item:StagedItem}[]=[]
  const expected=new Map<FieldsImportSection,number>(SECTIONS.map((section)=>[section,sectionItems(plan,section).length]))
  const seen=new Map<FieldsImportSection,number>(),identities=new Set<string>()
  for(const row of rows){if(!SECTIONS.includes(row.section as FieldsImportSection))fail('integrity','staging contains unknown section');const section=row.section as FieldsImportSection,ordinal=Number(row.ordinal);if(!Number.isSafeInteger(ordinal)||ordinal<0||ordinal>=expected.get(section)!)fail('integrity','staging ordinal is invalid');const identity=`${section}:${ordinal}`;if(identities.has(identity))fail('integrity','staging contains duplicate ordinal');identities.add(identity);const item=parseStagedItem(row.payload),canonicalHash=await fieldsRequestHash(snapshotStorage(item,'staged.item'));if(canonicalHash!==row.canonicalHash)fail('integrity','staging payload hash mismatch');seen.set(section,(seen.get(section)??0)+1);output.push({section,ordinal,item})}
  for(const section of SECTIONS)if((seen.get(section)??0)!==expected.get(section))fail('integrity',`staging section ${section} is incomplete`)
  output.sort((left,right)=>SECTIONS.indexOf(left.section)-SECTIONS.indexOf(right.section)||left.ordinal-right.ordinal)
  return Object.freeze(output)
}
function sensitiveFieldKeys(fields:readonly AnyFieldDefinition[],out=new Set<string>()):Set<string>{for(const field of fields){if(field.type==='password'||field.type==='clone')out.add(field.key);if(field.type==='group'||field.type==='repeater')sensitiveFieldKeys((field.settings as {fields:readonly AnyFieldDefinition[]}).fields,out);if(field.type==='flexible')for(const layout of (field.settings as {layouts:readonly {fields:readonly AnyFieldDefinition[]}[]}).layouts)sensitiveFieldKeys(layout.fields,out)}return out}
function filterWritableValues(fields:readonly AnyFieldDefinition[],input:Readonly<Record<string,unknown>>):Readonly<Record<string,unknown>>{
  const out:Record<string,unknown>={}
  for(const field of fields){if(field.type==='password'||field.type==='clone'||!Object.prototype.hasOwnProperty.call(input,field.key))continue;const value=input[field.key]
    if(field.type==='group'&&value&&typeof value==='object'&&!Array.isArray(value))out[field.key]=filterWritableValues((field.settings as {fields:readonly AnyFieldDefinition[]}).fields,value as Record<string,unknown>)
    else if(field.type==='repeater'&&Array.isArray(value))out[field.key]=Object.freeze(value.map((raw)=>{const row=plain(raw,field.key),values=plain(row.values,`${field.key}.values`);return Object.freeze({...row,values:filterWritableValues((field.settings as {fields:readonly AnyFieldDefinition[]}).fields,values)})}))
    else if(field.type==='flexible'&&Array.isArray(value))out[field.key]=Object.freeze(value.map((raw)=>{const row=plain(raw,field.key),layout=(field.settings as {layouts:readonly {key:string;fields:readonly AnyFieldDefinition[]}[]}).layouts.find((candidate)=>candidate.key===row.layoutKey);if(!layout)return row;return Object.freeze({...row,values:filterWritableValues(layout.fields,plain(row.values,`${field.key}.values`))})}))
    else out[field.key]=value
  }
  return Object.freeze(out)
}
async function writeImportedGroupValues(tx:FieldsTransaction,plan:FieldsImportPlan,refValue:EntityRef,groupKey:string,sourceRevision:number,values:Readonly<Record<string,unknown>>,sessionId:string,registry:FieldTypeRegistry,context:FieldsContext):Promise<void>{
  const source=plan.manifest.definitions.versions.find((item)=>item.groupKey===groupKey&&item.revision===sourceRevision);if(!source)fail('integrity',`missing source group definition ${groupKey}@${sourceRevision}`)
  const destinationRevision=mappedRevision(plan,'grouprev',groupKey,sourceRevision),group=createPortableCloneProjector(plan.manifest.definitions.versions)(source.definition),writable=importWritableGroup(group),filtered=filterWritableValues(group.fields,values),runtimeContext=Object.freeze({...context,fieldTypeRegistry:registry})
  const validated=isEmptied(filtered)?filtered:await __fieldBlockLifecycleInternals.validateBlockFieldMap(writable.fields,filtered,runtimeContext as FieldsContext,`import.${refValue.entityType}.${refValue.entityId}.${groupKey}`,'stored-values')
  const existing=await execRows<Record<string,unknown>>(tx,sql`SELECT node_id AS "nodeId",path,parent_node_id AS "parentNodeId",field_key AS "fieldKey" FROM field_value_nodes WHERE entity_type=${refValue.entityType} AND entity_id=${refValue.entityId} AND group_key=${groupKey} ORDER BY path`),byPath=new Map(existing.map((row)=>[String(row.path),String(row.nodeId)])),byId=new Map(existing.map((row)=>[String(row.nodeId),row])),protectedIds=new Set<string>(),sensitiveKeys=sensitiveFieldKeys(group.fields)
  for(const row of existing)if(sensitiveKeys.has(String(row.fieldKey))){let cursor:Record<string,unknown>|undefined=row;while(cursor){const id=String(cursor.nodeId);if(protectedIds.has(id))break;protectedIds.add(id);const parentId:unknown=cursor.parentNodeId;cursor=parentId===null||parentId===undefined?undefined:byId.get(String(parentId))}}
  if(protectedIds.size){const ids=[...protectedIds];await tx.execute(sql`UPDATE field_value_nodes SET definition_revision=${destinationRevision},host_session_id=${sessionId},updated_at=${new Date().toISOString()} WHERE node_id IN (${sql.join(ids.map((id)=>sql`${id}`),sql`, `)})`);await tx.execute(sql`DELETE FROM field_value_nodes WHERE entity_type=${refValue.entityType} AND entity_id=${refValue.entityId} AND group_key=${groupKey} AND node_id NOT IN (${sql.join(ids.map((id)=>sql`${id}`),sql`, `)})`)}else await tx.execute(sql`DELETE FROM field_value_nodes WHERE entity_type=${refValue.entityType} AND entity_id=${refValue.entityId} AND group_key=${groupKey}`)
  const generated=new Map<string,string>(),nodeIdForPath=(path:string)=>byPath.get(path)??generated.get(path)??(()=>{const id=crypto.randomUUID();generated.set(path,id);return id})(),rows=encodeFieldValueNodes(writable,validated,{entityType:refValue.entityType,entityId:refValue.entityId,definitionRevision:destinationRevision,nodeIdForPath,...(context.cloneResolver?{cloneResolver:{resolve:(definition)=>context.cloneResolver!.resolve(definition)}}:{})})
  const written=rows.filter((row)=>!protectedIds.has(row.nodeId)),now=new Date().toISOString();if(written.length)await tx.execute(sql`INSERT INTO field_value_nodes (node_id,entity_type,entity_id,group_key,definition_revision,field_key,path,parent_node_id,row_id,layout_key,node_kind,ordinal,is_null,value_text,value_number,value_boolean,value_date_time,value_ref,value_json,host_session_id,created_at,updated_at) VALUES ${sql.join(written.map((row)=>sql`(${row.nodeId},${row.entityType},${row.entityId},${row.groupKey},${row.definitionRevision},${row.fieldKey},${row.path},${row.parentNodeId},${row.rowId},${row.layoutKey},${row.nodeKind},${row.ordinal},${row.isNull},${row.valueText},${row.valueNumber},${row.valueBoolean},${row.valueDateTime},${row.valueRef},${row.valueJson},${sessionId},${now},${now})`),sql`, `)}`)
}

async function applyDefinitionStagedItem(tx:FieldsTransaction,plan:FieldsImportPlan,sessionId:string,staged:StagedItem):Promise<boolean>{
  if(staged.action==='skip')return true
  const after=plain(staged.after,'staged.after')
  if(staged.kind==='groupVersion'){
    const groupKey=boundedString(after.groupKey,'staged.groupVersion.groupKey',128),revision=positive(after.revision,'staged.groupVersion.revision'),definition=after.definition as unknown as FieldGroup,canonicalHash=boundedString(after.canonicalHash,'staged.groupVersion.canonicalHash',128)
    if(await canonicalFieldGroupHash(definition)!==canonicalHash)fail('integrity','staged group definition hash mismatch')
    await tx.execute(sql`INSERT INTO field_definition_versions (group_key,revision,canonical_hash,definition,origin,host_session_id,created_at) VALUES (${groupKey},${revision},${canonicalHash},${JSON.stringify(definition)},'import',${sessionId},${dateString(after.createdAt,'staged.groupVersion.createdAt')})`)
    return true
  }
  if(staged.kind==='groupCurrent'){
    const definition=after.definition as unknown as FieldGroup,currentRevision=positive(after.currentRevision,'staged.groupCurrent.currentRevision'),canonicalHash=await canonicalFieldGroupHash(definition),before=staged.before===null?null:plain(staged.before,'staged.groupCurrent.before'),now=new Date().toISOString()
    if(staged.action==='shadow'){
      if(!before||before.origin!=='code')fail('stale-plan','group code collision no longer exists')
      await tx.execute(sql`UPDATE field_group_definitions SET version=version+1,shadowed_db_version=${currentRevision},updated_at=${now} WHERE key=${definition.key} AND origin='code'`)
      return true
    }
    if(before){const version=Number(before.version)+1;if(!Number.isSafeInteger(version)||version<2)fail('integrity','staged group before-image version is invalid');await tx.execute(sql`UPDATE field_group_definitions SET origin='import',version=${version},active=${definition.active},current_revision=${currentRevision},canonical_hash=${canonicalHash},definition=${storedJsonText(definition,'before.definition')},shadowed_db_version=NULL,host_session_id=${sessionId},updated_at=${now} WHERE key=${definition.key}`)}
    else await tx.execute(sql`INSERT INTO field_group_definitions (key,origin,version,active,current_revision,canonical_hash,definition,shadowed_db_version,host_session_id,created_at,updated_at) VALUES (${definition.key},'import',1,${definition.active},${currentRevision},${canonicalHash},${JSON.stringify(definition)},NULL,${sessionId},${now},${now})`)
    return true
  }
  if(staged.kind==='optionsPage'){
    const definition=__optionsLifecycleInternals.normalizeOptionsPage(after.definition as never),currentRevision=positive(after.currentRevision,'staged.optionsPage.currentRevision'),canonicalHash=await fieldsRequestHash(definition),beforeBundle=staged.before===null?null:plain(staged.before,'staged.optionsPage.before'),before=beforeBundle&&beforeBundle.current?plain(beforeBundle.current,'staged.optionsPage.before.current'):null,versionBefore=beforeBundle&&beforeBundle.version?plain(beforeBundle.version,'staged.optionsPage.before.version'):null,now=new Date().toISOString()
    if(!versionBefore)await tx.execute(sql`INSERT INTO field_options_definition_versions (options_key,revision,canonical_hash,definition,origin,host_session_id,created_at) VALUES (${definition.key},${currentRevision},${canonicalHash},${JSON.stringify(definition)},'import',${sessionId},${now})`)
    else if(String(versionBefore.canonicalHash)!==canonicalHash&&Number(versionBefore.revision)===currentRevision)fail('stale-plan','options immutable revision changed')
    if(staged.action==='shadow'){
      if(!before||before.origin!=='code')fail('stale-plan','options code collision no longer exists')
      await tx.execute(sql`UPDATE field_options_definitions SET version=version+1,shadowed_db_version=${currentRevision},updated_at=${now} WHERE key=${definition.key} AND origin='code'`)
      return true
    }
    if(before){const version=Number(before.version)+1;await tx.execute(sql`UPDATE field_options_definitions SET origin='import',version=${version},active=true,current_revision=${currentRevision},canonical_hash=${canonicalHash},definition=${storedJsonText(definition,'before.definition')},shadowed_db_version=NULL,host_session_id=${sessionId},updated_at=${now} WHERE key=${definition.key}`)}
    else await tx.execute(sql`INSERT INTO field_options_definitions (key,origin,version,active,current_revision,canonical_hash,definition,shadowed_db_version,host_session_id,created_at,updated_at) VALUES (${definition.key},'import',1,true,${currentRevision},${canonicalHash},${JSON.stringify(definition)},NULL,${sessionId},${now},${now})`)
    return true
  }
  if(staged.kind==='blockVersion'){
    const blockKey=boundedString(after.blockKey,'staged.blockVersion.blockKey',128),revision=positive(after.revision,'staged.blockVersion.revision'),definition=__fieldBlockLifecycleInternals.normalizeDefinition(after.definition as never),canonicalHash=boundedString(after.canonicalHash,'staged.blockVersion.canonicalHash',128)
    if(await fieldsRequestHash(definition)!==canonicalHash)fail('integrity','staged block definition hash mismatch')
    await tx.execute(sql`INSERT INTO field_block_definition_versions (block_key,revision,canonical_hash,definition,origin,host_session_id,created_at) VALUES (${blockKey},${revision},${canonicalHash},${JSON.stringify(definition)},'import',${sessionId},${dateString(after.createdAt,'staged.blockVersion.createdAt')})`)
    return true
  }
  if(staged.kind==='blockCurrent'){
    const definition=__fieldBlockLifecycleInternals.normalizeDefinition(after.definition as never),currentRevision=positive(after.currentRevision,'staged.blockCurrent.currentRevision'),canonicalHash=await fieldsRequestHash(definition),before=staged.before===null?null:plain(staged.before,'staged.blockCurrent.before'),now=new Date().toISOString()
    if(staged.action==='shadow'){
      if(!before||before.origin!=='code')fail('stale-plan','block code collision no longer exists')
      await tx.execute(sql`UPDATE field_block_definitions SET version=version+1,shadowed_db_version=${currentRevision},updated_at=${now} WHERE key=${definition.key} AND origin='code'`)
      return true
    }
    if(before){const version=Number(before.version)+1;await tx.execute(sql`UPDATE field_block_definitions SET origin='import',version=${version},active=true,current_revision=${currentRevision},canonical_hash=${canonicalHash},definition=${storedJsonText(definition,'before.definition')},shadowed_db_version=NULL,host_session_id=${sessionId},updated_at=${now} WHERE key=${definition.key}`)}
    else await tx.execute(sql`INSERT INTO field_block_definitions (key,origin,version,active,current_revision,canonical_hash,definition,shadowed_db_version,host_session_id,created_at,updated_at) VALUES (${definition.key},'import',1,true,${currentRevision},${canonicalHash},${JSON.stringify(definition)},NULL,${sessionId},${now},${now})`)
    return true
  }
  return false
}

type BlocksOfImport = () => Promise<ResolvedFieldBlockRegistry>
/** The blocks as they are once this import is published, because its documents are checked before that. Read once for a whole step. */
function blocksOfImport(tx: FieldsReader, plan: FieldsImportPlan, codeRegistry: CodeFieldsRegistrySnapshot): BlocksOfImport {
  const { versions, blockVersions } = plan.manifest.definitions
  const read = async () => withImportedVersions(
    await resolveFieldBlocks(tx, { codeBlocks: codeRegistry.blocks }),
    await Promise.all(blockVersions.map(async ({ blockKey, revision, definition: source, createdAt }) => {
      const definition = remapBlockDefinition(plan, source)
      return { blockKey, revision: mappedRevision(plan, 'blockrev', blockKey, revision), canonicalHash: await fieldsRequestHash(definition), definition, createdAt: new Date(createdAt), origin: 'import' as const }
    })),
    versions.map(({ groupKey, revision, createdAt, ...version }) =>
      ({ ...version, groupKey, revision: mappedRevision(plan, 'grouprev', groupKey, revision), createdAt: new Date(createdAt), origin: 'import' as const })),
  )
  let blocks: Promise<ResolvedFieldBlockRegistry> | undefined
  return () => blocks ??= read()
}
/** A document can have a block that is switched off by now. It stays as it is. */
async function validateImportedBlockDocument(tx:FieldsReader,document:BlockDocument,registry:FieldTypeRegistry,blocks:BlocksOfImport,context:FieldsContext):Promise<string>{
  const runtimeContext=Object.freeze({...context,fieldTypeRegistry:registry}),validated=await validateBlockDocument(document,await blocks(),createReusableBlockResolver(tx),runtimeContext,{...STORED_BLOCK_POLICY,allowUnknownPreserved:true})
  return serializeBlockDocument(validated)
}
/** The file has nothing for this group, so its required fields are empty, too. */
const isEmptied=(values:Readonly<Record<string,unknown>>):boolean=>Object.keys(values).length===0
async function normalizeStagedForPublish(tx:FieldsReader,plan:FieldsImportPlan,item:StagedItem,registry:FieldTypeRegistry,blocks:BlocksOfImport,context:FieldsContext,pinsMapped=false):Promise<StagedItem>{
  if(item.action==='skip')return item
  const after=plain(item.after,'staged.after')
  if(item.kind==='entity'||item.kind==='optionsValues'){
    const projectClones = createPortableCloneProjector(plan.manifest.definitions.versions)
    const values=plain(after.values,'staged.values'),versions=revisionsMap(after.definitionVersions,'staged.definitionVersions'),normalized:Record<string,unknown>={},refValue=item.kind==='entity'?ref(after.sourceRef,'staged.entity.sourceRef'):{entityType:'options',entityId:boundedString(after.pageKey,'staged.options.pageKey',128)},runtimeContext=Object.freeze({...context,fieldTypeRegistry:registry}) as FieldsContext
    for(const [groupKey,value] of Object.entries(values)){const revision=versions[groupKey],source=plan.manifest.definitions.versions.find((entry)=>entry.groupKey===groupKey&&entry.revision===revision);if(!revision||!source)fail('integrity',`missing source group definition ${groupKey}`);const group=projectClones(source.definition),writable=importWritableGroup(group),filtered=filterWritableValues(group.fields,plain(value,`staged.values.${groupKey}`));normalized[groupKey]=isEmptied(filtered)?filtered:await __fieldBlockLifecycleInternals.validateBlockFieldMap(writable.fields,filtered,runtimeContext,`import.${refValue.entityType}.${refValue.entityId}.${groupKey}`,'stored-values')}
    return Object.freeze({...item,after:snapshotStorage({...after,values:Object.freeze(normalized)},'staged.normalized')})
  }
  if(item.kind==='revision'){
    const projectClones=createPortableCloneProjector(plan.manifest.definitions.versions),versions=revisionsMap(after.definitionVersions,'staged.revision.definitionVersions'),values:Record<string,unknown>={...plain(after.values,'staged.revision.values')}
    for(const [groupKey,value] of Object.entries(values)){const source=plan.manifest.definitions.versions.find((entry)=>entry.groupKey===groupKey&&entry.revision===versions[groupKey]);if(!source)fail('integrity',`missing source group definition ${groupKey}`);values[groupKey]=await cleanRichText(projectClones(source.definition).fields,plain(value,`staged.revision.values.${groupKey}`),context.sanitizer)}
    if(after.blockDocument===undefined)return Object.freeze({...item,after:snapshotStorage({...after,values},'staged.normalized')})
    const parsed=blockDocument(after.blockDocument,'staged.revision.blockDocument'),document=pinsMapped?parsed:remapBlockPins(plan,parsed),serialized=await validateImportedBlockDocument(tx,document,registry,blocks,context);return Object.freeze({...item,after:snapshotStorage({...after,values,blockDocument:JSON.parse(serialized)},'staged.normalized')})
  }
  if(item.kind==='blockDocument'){const parsed=blockDocument(after.document,'staged.blockDocument.document'),document=pinsMapped?parsed:remapBlockPins(plan,parsed),serialized=await validateImportedBlockDocument(tx,document,registry,blocks,context);return Object.freeze({...item,after:snapshotStorage({...after,document:JSON.parse(serialized)},'staged.normalized')})}
  return item
}
const mayEditReadOnly=(context:FieldsContext):boolean=>can(requireAuthorizedFieldsContext(context).actor,'fields.editReadOnly')
/** The read-only fields that an import changes on records that are here already. A record is here when something of it is replaced, or when `isHere` says so. */
async function readOnlyConflicts(db:FieldsReader,plan:FieldsImportPlan,staged:readonly {readonly item:StagedItem}[],registry:FieldTypeRegistry,context:FieldsContext,isHere:(record:string)=>boolean):Promise<readonly FieldsImportConflict[]>{
  const records=staged.flatMap(({item}):ReplacedRecord[]=>{
    if(item.action!=='apply'||!['entity','optionsValues','blockDocument'].includes(item.kind))return []
    const after=plain(item.after,'staged.after')
    if(item.kind==='blockDocument')return [{section:'blockDocuments',ref:ref(after.sourceRef,'staged.blockDocument.sourceRef'),blocks:{before:item.before===null?undefined:blockDocument(corpusJson(plain(item.before,'staged.before').document,'staged.before.document'),'staged.before.document'),after:blockDocument(after.document,'staged.blockDocument.document')}}]
    const target=item.kind==='entity'?ref(after.sourceRef,'staged.entity.sourceRef'):{entityType:'options',entityId:boundedString(after.pageKey,'staged.options.pageKey',128)}
    return [{section:item.kind==='entity'?'entities':'options',ref:target,values:{before:Array.isArray(item.before)?item.before:[],after:plain(after.values,'staged.values'),versions:revisionsMap(after.definitionVersions,'staged.definitionVersions')}}]
  })
  const replaced=new Set(records.filter(({values,blocks})=>(values?.before.length??0)>0||blocks?.before!==undefined).map((record)=>sourceKey(record.ref)))
  const here=records.filter((record)=>replaced.has(sourceKey(record.ref))||isHere(sourceKey(record.ref)))
  const changed=await readOnlyFieldsChanged(db,here,plan.manifest.definitions.versions,(groupKey,revision)=>mappedRevision(plan,'grouprev',groupKey,revision),registry,context.cloneResolver)
  return changed.map(({section,at})=>Object.freeze({section,sourceKey:at,kind:'unauthorized' as const}))
}
/** Somebody else can have started the import, so publishing it and taking it back look again. */
async function assertMayChangeReadOnly(db:FieldsReader,plan:FieldsImportPlan,staged:readonly {readonly item:StagedItem}[],registry:FieldTypeRegistry,context:FieldsContext,kind:'publish'|'undo'):Promise<void>{
  if(plan.policy!=='replaceMapped'||mayEditReadOnly(context)||!await anyReadOnly(db,plan.manifest.definitions.versions))return
  const records=kind==='publish'?await readRecordsBefore(db,plan.scope):undefined
  const changed=await readOnlyConflicts(db,plan,staged,registry,context,(at)=>records!==undefined&&(records.nodes.has(at)||records.documents.has(at)))
  if(changed.length>0)fail('access-denied',describeReadOnly(changed))
}
async function applyValueStagedItem(tx:FieldsTransaction,plan:FieldsImportPlan,sessionId:string,staged:StagedItem,registry:FieldTypeRegistry,context:FieldsContext):Promise<boolean>{
  if(staged.action==='skip')return staged.kind==='entity'||staged.kind==='optionsValues'
  const after=plain(staged.after,'staged.after')
  if(staged.kind==='entity'){
    const refValue=ref(after.sourceRef,'staged.entity.sourceRef'),values=plain(after.values,'staged.entity.values'),versions=revisionsMap(after.definitionVersions,'staged.entity.definitionVersions')
    for(const [groupKey,value] of Object.entries(values)){const sourceRevision=versions[groupKey];if(!sourceRevision)fail('integrity',`entity value has no pinned revision for ${groupKey}`);await writeImportedGroupValues(tx,plan,refValue,groupKey,sourceRevision,plain(value,`staged.entity.values.${groupKey}`),sessionId,registry,context)}
    return true
  }
  if(staged.kind==='optionsValues'){
    const pageKey=boundedString(after.pageKey,'staged.options.pageKey',128),values=plain(after.values,'staged.options.values'),versions=revisionsMap(after.definitionVersions,'staged.options.definitionVersions')
    for(const [groupKey,value] of Object.entries(values)){const sourceRevision=versions[groupKey];if(!sourceRevision)fail('integrity',`options value has no pinned revision for ${groupKey}`);await writeImportedGroupValues(tx,plan,{entityType:'options',entityId:pageKey},groupKey,sourceRevision,plain(value,`staged.options.values.${groupKey}`),sessionId,registry,context)}
    return true
  }
  return false
}

async function applySnapshotStagedItem(tx:FieldsTransaction,plan:FieldsImportPlan,sessionId:string,staged:StagedItem,principalId:string,registry:FieldTypeRegistry,blocks:BlocksOfImport,context:FieldsContext):Promise<boolean>{
  if(staged.action==='skip')return staged.kind==='revision'||staged.kind==='blockDocument'
  const after=plain(staged.after,'staged.after')
  if(staged.kind==='revision'){
    const destinationRevisionId=boundedString(after.destinationRevisionId,'staged.revision.destinationRevisionId',128),sourceRef=ref(after.sourceRef,'staged.revision.sourceRef'),sourceRevisionKey=boundedString(after.sourceRevisionKey,'staged.revision.sourceRevisionKey',512),definitionVersions=destinationDefinitionVersions(plan,revisionsMap(after.definitionVersions,'staged.revision.definitionVersions')),values=jsonStorage(after.values,'staged.revision.values')
    if(mappedRevisionId(plan,sourceRevisionKey)!==destinationRevisionId)fail('integrity','revision destination identity differs from plan')
    let serializedBlock:string|null=null
    if(after.blockDocument!==undefined){const document=blockDocument(after.blockDocument,'staged.revision.blockDocument');serializedBlock=await validateImportedBlockDocument(tx,document,registry,blocks,context)}
    await tx.execute(sql`INSERT INTO field_revisions (id,entity_type,entity_id,parent_revision_id,parent_autosave_id,kind,retention_class,definition_versions,"values",block_document,created_at,created_by,source_version,host_session_id) VALUES (${destinationRevisionId},${sourceRef.entityType},${sourceRef.entityId},${boundedString(after.parentRevisionKey,'staged.revision.parentRevisionKey',512)},NULL,'revision',NULL,${JSON.stringify(definitionVersions)},${JSON.stringify(values)},${serializedBlock},${dateString(after.createdAt,'staged.revision.createdAt')},${boundedString(after.createdBySourceId,'staged.revision.createdBySourceId',512)},${String(revisionSourceVersion(after.sourceVersion,'staged.revision.sourceVersion'))},${sessionId})`)
    return true
  }
  if(staged.kind==='blockDocument'){
    const sourceRef=ref(after.sourceRef,'staged.blockDocument.sourceRef'),document=blockDocument(after.document,'staged.blockDocument.document'),serialized=await validateImportedBlockDocument(tx,document,registry,blocks,context),definitionVersions=destinationDefinitionVersions(plan,revisionsMap(after.definitionVersions,'staged.blockDocument.definitionVersions')),before=staged.before===null?null:plain(staged.before,'staged.blockDocument.before'),numericVersion=Number(before?.version??0)+1,parentRevisionId=`fields-import:${plan.manifestHash.slice(0,32)}:${(await fieldsRequestHash(sourceRef)).slice(0,24)}`,now=new Date().toISOString()
    if(!Number.isSafeInteger(numericVersion)||numericVersion<1)fail('integrity','block document before-image version is invalid')
    await tx.execute(sql`INSERT INTO field_block_documents (entity_type,entity_id,version,document,definition_versions,parent_revision_id,host_session_id,updated_by,updated_at) VALUES (${sourceRef.entityType},${sourceRef.entityId},${numericVersion},${serialized},${JSON.stringify(definitionVersions)},${parentRevisionId},${sessionId},${principalId},${now}) ON CONFLICT (entity_type,entity_id) DO UPDATE SET version=EXCLUDED.version,document=EXCLUDED.document,definition_versions=EXCLUDED.definition_versions,parent_revision_id=EXCLUDED.parent_revision_id,host_session_id=EXCLUDED.host_session_id,updated_by=EXCLUDED.updated_by,updated_at=EXCLUDED.updated_at`)
    return true
  }
  return false
}
async function applyStagedItem(tx:FieldsTransaction,plan:FieldsImportPlan,sessionId:string,staged:StagedItem,principalId:string,registry:FieldTypeRegistry,blocks:BlocksOfImport,context:FieldsContext):Promise<void>{
  if(await applyDefinitionStagedItem(tx,plan,sessionId,staged))return
  if(await applyValueStagedItem(tx,plan,sessionId,staged,registry,context))return
  if(await applySnapshotStagedItem(tx,plan,sessionId,staged,principalId,registry,blocks,context))return
  fail('integrity',`unknown staged item kind ${staged.kind}`)
}

const CORPUS_KEYS={
  documents:(r)=>`${r.entityType}\0${r.entityId}`,revisions:(r)=>String(r.id),groups:(r)=>String(r.key),groupVersions:(r)=>`${r.groupKey}@${r.revision}`,
  options:(r)=>String(r.key),optionVersions:(r)=>`${r.optionsKey}@${r.revision}`,blocks:(r)=>String(r.key),blockVersions:(r)=>`${r.blockKey}@${r.revision}`,
} satisfies Record<Exclude<ValueCorpusPart,'nodes'>,(row:Record<string,unknown>)=>string>
/** Rows that change one after the other. */
function changing(rows:readonly FieldStorageValue[],key:(row:Record<string,unknown>)=>string){
  const byKey=new Map(rows.map((row)=>[key(plain(row,'corpus.row')),row]))
  return {put:(row:FieldStorageValue):void=>{byKey.set(key(plain(row,'corpus.row')),row)},drop:(identity:string):void=>{byKey.delete(identity)},rows:():readonly FieldStorageValue[]=>[...byKey.values()]}
}
/** What there is, as a prediction changes it. */
function changingCorpus(snapshot:FieldsValueCorpusSnapshot){
  const nodes=new Map<string,FieldStorageValue[]>(),scopeOf=(entityType:unknown,entityId:unknown,groupKey:unknown)=>`${entityType}\0${entityId}\0${groupKey}`
  for(const raw of snapshot.nodes){const row=plain(raw,'node'),at=scopeOf(row.entityType,row.entityId,row.groupKey),list=nodes.get(at);if(list)list.push(raw);else nodes.set(at,[raw])}
  const documents=changing(snapshot.documents,CORPUS_KEYS.documents),revisions=changing(snapshot.revisions,CORPUS_KEYS.revisions),groups=changing(snapshot.groups,CORPUS_KEYS.groups),groupVersions=changing(snapshot.groupVersions,CORPUS_KEYS.groupVersions)
  const options=changing(snapshot.options,CORPUS_KEYS.options),optionVersions=changing(snapshot.optionVersions,CORPUS_KEYS.optionVersions),blocks=changing(snapshot.blocks,CORPUS_KEYS.blocks),blockVersions=changing(snapshot.blockVersions,CORPUS_KEYS.blockVersions)
  return {
    documents,revisions,groups,groupVersions,options,optionVersions,blocks,blockVersions,
    nodesOf:({entityType,entityId}:EntityRef,groupKey:string):readonly FieldStorageValue[]=>nodes.get(scopeOf(entityType,entityId,groupKey))??[],
    setNodes:({entityType,entityId}:EntityRef,groupKey:string,rows:FieldStorageValue[]):void=>{nodes.set(scopeOf(entityType,entityId,groupKey),rows)},
    snapshot:():FieldsValueCorpusSnapshot=>sortedCorpus({scope:snapshot.scope,nodes:[...nodes.values()].flat(),documents:documents.rows(),revisions:revisions.rows(),groups:groups.rows(),groupVersions:groupVersions.rows(),options:options.rows(),optionVersions:optionVersions.rows(),blocks:blocks.rows(),blockVersions:blockVersions.rows()}),
  }
}
/** In the order in which D1 reads it, column by column and byte by byte, because the two are compared by their hash. */
function sortedCorpus(snapshot:FieldsValueCorpusSnapshot):FieldsValueCorpusSnapshot{
  const sort=(rows:readonly FieldStorageValue[],...columns:readonly string[])=>Object.freeze([...rows].sort((left,right)=>{
    const a=left as Record<string,string|number>,b=right as Record<string,string|number>
    for(const column of columns)if(a[column]!==b[column])return (a[column] as string)<(b[column] as string)?-1:1
    return 0
  }))
  return Object.freeze({...snapshot,nodes:sort(snapshot.nodes,'entityType','entityId','groupKey','path'),documents:sort(snapshot.documents,'entityType','entityId'),revisions:sort(snapshot.revisions,'entityType','entityId','createdAt','id'),groups:sort(snapshot.groups,'key'),groupVersions:sort(snapshot.groupVersions,'groupKey','revision'),options:sort(snapshot.options,'key'),optionVersions:sort(snapshot.optionVersions,'optionsKey','revision'),blocks:sort(snapshot.blocks,'key'),blockVersions:sort(snapshot.blockVersions,'blockKey','revision')})
}
const PUBLISH_KIND_ORDER: Readonly<Record<string,number>>=Object.freeze({groupVersion:0,groupCurrent:1,optionsPage:2,blockVersion:3,blockCurrent:4,entity:5,optionsValues:5,revision:6,blockDocument:7})
function inFieldsPublicationOrder(staged:readonly {section:FieldsImportSection;ordinal:number;item:StagedItem}[]):readonly {section:FieldsImportSection;ordinal:number;item:StagedItem}[]{
  return Object.freeze([...staged].sort((left,right)=>(PUBLISH_KIND_ORDER[left.item.kind]??Number.MAX_SAFE_INTEGER)-(PUBLISH_KIND_ORDER[right.item.kind]??Number.MAX_SAFE_INTEGER)||SECTIONS.indexOf(left.section)-SECTIONS.indexOf(right.section)||left.ordinal-right.ordinal))
}
async function publishedFieldsCorpus(initial:FieldsValueCorpusSnapshot,journal:Pick<FieldsImportJournal,'staging'>,plan:FieldsImportPlan,staged:readonly {section:FieldsImportSection;ordinal:number;item:StagedItem}[]):Promise<FieldsValueCorpusSnapshot>{
  const corpus=changingCorpus(initial),sessionId=journal.staging.hostSessionId
  const projectClones = createPortableCloneProjector(plan.manifest.definitions.versions)
  for(const {item} of inFieldsPublicationOrder(staged)){
    if(item.action==='skip')continue
    const after=plain(item.after,'staged.after')
    if(item.kind==='groupVersion'){const row=canonicalDefinitionVersionRow({groupKey:after.groupKey,revision:after.revision,canonicalHash:after.canonicalHash,definition:after.definition,origin:'import',hostSessionId:sessionId},'groupKey','groupVersion');corpus.groupVersions.put(row);continue}
    if(item.kind==='blockVersion'){const row=canonicalDefinitionVersionRow({blockKey:after.blockKey,revision:after.revision,canonicalHash:after.canonicalHash,definition:after.definition,origin:'import',hostSessionId:sessionId},'blockKey','blockVersion');corpus.blockVersions.put(row);continue}
    if(item.kind==='groupCurrent'||item.kind==='blockCurrent'||item.kind==='optionsPage'){
      const definition=after.definition as {key:string;active?:boolean},before=item.before===null?null:plain(item.before,'staged.before'),currentBefore=item.kind==='optionsPage'&&before?.current?plain(before.current,'staged.before.current'):before,shadow=item.action==='shadow',currentRevision=positive(after.currentRevision,'staged.currentRevision'),canonicalHash=item.kind==='groupCurrent'?await canonicalFieldGroupHash(after.definition as FieldGroup):await fieldsRequestHash(item.kind==='optionsPage'?__optionsLifecycleInternals.normalizeOptionsPage(after.definition as never):__fieldBlockLifecycleInternals.normalizeDefinition(after.definition as never)),row=canonicalCurrentDefinitionRow({key:definition.key,origin:shadow?currentBefore?.origin??'code':'import',version:Number(currentBefore?.version??0)+1,active:shadow?currentBefore?.active??true:definition.active??true,currentRevision:shadow?currentBefore?.currentRevision:currentRevision,canonicalHash:shadow?currentBefore?.canonicalHash:canonicalHash,definition:shadow?currentBefore?.definition:definition,shadowedDbVersion:shadow?currentRevision:null,hostSessionId:shadow?currentBefore?.hostSessionId:sessionId},item.kind)
      if(item.kind==='groupCurrent')corpus.groups.put(row)
      else if(item.kind==='blockCurrent')corpus.blocks.put(row)
      else {corpus.options.put(row);const bundle=before,versionBefore=bundle?.version?plain(bundle.version,'staged.before.version'):null;if(!versionBefore){const versionRow=canonicalDefinitionVersionRow({optionsKey:definition.key,revision:currentRevision,canonicalHash,definition,origin:'import',hostSessionId:sessionId},'optionsKey','optionVersion');corpus.optionVersions.put(versionRow)}}
      continue
    }
    if(item.kind==='entity'||item.kind==='optionsValues'){
      const refValue=item.kind==='entity'?ref(after.sourceRef,'staged.entity.sourceRef'):{entityType:'options',entityId:boundedString(after.pageKey,'staged.options.pageKey',128)},values=plain(after.values,'staged.values'),versions=revisionsMap(after.definitionVersions,'staged.definitionVersions')
      for(const [groupKey,value] of Object.entries(values)){const sourceRevision=versions[groupKey];if(!sourceRevision)fail('integrity',`value has no pinned revision for ${groupKey}`);const source=plan.manifest.definitions.versions.find((entry)=>entry.groupKey===groupKey&&entry.revision===sourceRevision);if(!source)fail('integrity',`missing source group definition ${groupKey}@${sourceRevision}`);const destinationRevision=mappedRevision(plan,'grouprev',groupKey,sourceRevision),beforeRows=Array.isArray(item.before)?item.before.map((raw)=>plain(raw,'staged.before.node')).filter((row)=>row.groupKey===groupKey):[],byId=new Map(beforeRows.map((row)=>[String(row.nodeId),row])),protectedPaths=new Set<string>(),group=projectClones(source.definition),sensitiveKeys=sensitiveFieldKeys(group.fields);for(const row of beforeRows)if(sensitiveKeys.has(String(row.fieldKey))){let cursor:Record<string,unknown>|undefined=row;while(cursor){protectedPaths.add(String(cursor.path));const parentNodeId:unknown=cursor.parentNodeId;cursor=parentNodeId===null||parentNodeId===undefined?undefined:byId.get(String(parentNodeId))}}
        const retained=corpus.nodesOf(refValue,groupKey).map((raw)=>plain(raw,'node')).filter((row)=>protectedPaths.has(String(row.path))).map((row)=>canonicalNodeRow({...row,definitionRevision:destinationRevision,hostSessionId:sessionId})),writable=importWritableGroup(group),filtered=filterWritableValues(group.fields,plain(value,`staged.values.${groupKey}`)),rows=encodeFieldValueNodes(writable,filtered,{entityType:refValue.entityType,entityId:refValue.entityId,definitionRevision:destinationRevision,nodeIdForPath:(path)=>path})
        corpus.setNodes(refValue,groupKey,[...retained,...rows.filter((row)=>!protectedPaths.has(row.path)).map((row)=>canonicalNodeRow({...row,hostSessionId:sessionId}))])
      }
      continue
    }
    if(item.kind==='revision'){const sourceRef=ref(after.sourceRef,'staged.revision.sourceRef'),sourceRevisionKey=boundedString(after.sourceRevisionKey,'staged.revision.sourceRevisionKey',512),row=canonicalRevisionRow({id:boundedString(after.destinationRevisionId,'staged.revision.destinationRevisionId',128),entityType:sourceRef.entityType,entityId:sourceRef.entityId,parentRevisionId:boundedString(after.parentRevisionKey,'staged.revision.parentRevisionKey',512),parentAutosaveId:null,kind:'revision',retentionClass:null,definitionVersions:destinationDefinitionVersions(plan,revisionsMap(after.definitionVersions,'staged.revision.definitionVersions')),values:after.values,blockDocument:after.blockDocument===undefined?null:blockDocument(after.blockDocument,'staged.revision.blockDocument'),createdAt:dateString(after.createdAt,'staged.revision.createdAt'),createdBy:boundedString(after.createdBySourceId,'staged.revision.createdBySourceId',512),sourceVersion:String(revisionSourceVersion(after.sourceVersion,'staged.revision.sourceVersion')),hostSessionId:sessionId});corpus.revisions.put(row);continue}
    if(item.kind==='blockDocument'){const sourceRef=ref(after.sourceRef,'staged.blockDocument.sourceRef'),before=item.before===null?null:plain(item.before,'staged.blockDocument.before'),row=canonicalDocumentRow({entityType:sourceRef.entityType,entityId:sourceRef.entityId,version:Number(before?.version??0)+1,document:blockDocument(after.document,'staged.blockDocument.document'),definitionVersions:destinationDefinitionVersions(plan,revisionsMap(after.definitionVersions,'staged.blockDocument.definitionVersions')),hostSessionId:sessionId});corpus.documents.put(row);continue}
    fail('integrity',`unknown staged item kind ${item.kind}`)
  }
  return corpus.snapshot()
}

/** The values that an import replaces, with their ids and dates. */
function d1NodesBefore(staged:readonly {item:StagedItem}[]):readonly D1Rows[]{
  const rows:FieldStorageValue[]=[],scopes:(readonly [string,string,string])[]=[]
  for(const {item} of staged)if((item.kind==='entity'||item.kind==='optionsValues')&&item.action!=='skip'){
    for(const raw of Array.isArray(item.before)?item.before:[]){const row=plain(raw,'before.node');rows.push(snapshotStorage({...row,valueJson:row.valueJson===null||row.valueJson===undefined?null:corpusJson(row.valueJson,'before.node.valueJson'),legacySourceIds:row.legacySourceIds===null||row.legacySourceIds===undefined?null:corpusJson(row.legacySourceIds,'before.node.legacySourceIds')},'before.node'))}
    const after=plain(item.after,'staged.after'),{entityType,entityId}=item.kind==='entity'?ref(after.sourceRef,'staged.sourceRef'):{entityType:'options',entityId:String(after.pageKey)}
    for(const groupKey of Object.keys(plain(after.values,'staged.values')))scopes.push([entityType,entityId,groupKey])
  }
  if(!scopes.length)return []
  return [{
    rows,table:sql`field_value_nodes`,scope:sql`${D1_NODE_SCOPE} IN (SELECT ${D1_SCOPE_OF_VALUE} FROM json_each(${JSON.stringify(scopes)}))`,key:sql`node_id = ${ofExpected('nodeId')}`,
    row:sql`json_object('createdAt',created_at,'definitionRevision',definition_revision,'entityId',entity_id,'entityType',entity_type,'fieldKey',field_key,'groupKey',group_key,'hostSessionId',host_session_id,'isNull',is_null,'layoutKey',layout_key,'legacySourceHash',legacy_source_hash,'legacySourceIds',CASE WHEN legacy_source_ids IS NULL THEN NULL ELSE json(legacy_source_ids) END,'nodeId',node_id,'nodeKind',node_kind,'ordinal',ordinal,'parentNodeId',parent_node_id,'path',path,'rowId',row_id,'updatedAt',updated_at,'valueBoolean',value_boolean,'valueDateTime',value_date_time,'valueJson',CASE WHEN value_json IS NULL THEN NULL ELSE json(value_json) END,'valueNumber',value_number,'valueRef',value_ref,'valueText',value_text)`,
  }]
}
const D1_NODE_SCOPE=sql`(entity_type,entity_id,group_key)`,D1_SCOPE_OF_VALUE=sql`json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]')`
/** Takes the values of these groups away, unless a value somewhere else hangs on one of them. SQLite does not count the rows that go with their parent, so the second statement looks at what is left. */
function d1DropNodes(scopes:readonly (readonly [string,string,string])[]):readonly {statement:SQL;guard:SQL}[]{
  return byBytes(scopes,D1_JSON_BYTES).map((part)=>{
    const wanted=sql`IN (SELECT ${D1_SCOPE_OF_VALUE} FROM json_each(${JSON.stringify(part)}))`
    return {
      statement:sql`DELETE FROM field_value_nodes WHERE ${D1_NODE_SCOPE} ${wanted} AND NOT EXISTS (SELECT 1 FROM field_value_nodes parent JOIN field_value_nodes child ON child.parent_node_id=parent.node_id
        WHERE (parent.entity_type,parent.entity_id,parent.group_key) ${wanted} AND (child.entity_type<>parent.entity_type OR child.entity_id<>parent.entity_id OR child.group_key<>parent.group_key))`,
      guard:sql`SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM field_value_nodes WHERE ${D1_NODE_SCOPE} ${wanted}) THEN 1 ELSE json_extract('field node replacement drift','$') END`,
    }
  })
}

type D1PublicationRow = readonly (string | number | boolean | null)[]
type D1PublicationChunk = { readonly json: string; readonly count: number } | { readonly row: D1PublicationRow; readonly count: 1 }
const d1PublicationEncoder = new TextEncoder()

function* d1PublicationChunks(rows: readonly D1PublicationRow[]): Generator<D1PublicationChunk> {
  const maximum = D1_JSON_BYTES
  let chunk: string[] = [], bytes = 2
  for (const row of rows) {
    const json = JSON.stringify(row)
    const length = d1PublicationEncoder.encode(json).byteLength
    if (length + 2 > maximum) {
      if (row.some(value => typeof value === 'string' && d1PublicationEncoder.encode(value).byteLength > D1_ROW_BYTES)) {
        fail('limit', 'Fields publish row exceeds D1 value capacity', 'd1BoundValueBytes')
      }
      if (chunk.length) yield { json: `[${chunk.join(',')}]`, count: chunk.length }
      yield { row, count: 1 }
      chunk = []
      bytes = 2
      continue
    }
    if (bytes + length + Number(chunk.length > 0) > maximum) {
      yield { json: `[${chunk.join(',')}]`, count: chunk.length }
      chunk = []
      bytes = 2
    }
    bytes += length + Number(chunk.length > 0)
    chunk.push(json)
  }
  if (chunk.length) yield { json: `[${chunk.join(',')}]`, count: chunk.length }
}

function d1PublicationRows(columns: readonly string[], chunk: D1PublicationChunk) {
  const fields = columns.map((name, index) => {
    const value = 'row' in chunk ? sql`${chunk.row[index]}` : sql.raw(`json_extract(incoming.value,'$[${index}]')`)
    return sql`${value} AS ${sql.identifier(name)}`
  })
  const from = 'json' in chunk ? sql`FROM json_each(${chunk.json}) incoming ORDER BY CAST(incoming.key AS INTEGER)` : sql.empty()
  return sql`SELECT ${sql.join(fields, sql`, `)} ${from}`
}

const d1Publications = {
  field_definition_versions: ['group_key','revision','canonical_hash','definition','origin','host_session_id','created_at'],
  field_options_definition_versions: ['options_key','revision','canonical_hash','definition','origin','host_session_id','created_at'],
  field_block_definition_versions: ['block_key','revision','canonical_hash','definition','origin','host_session_id','created_at'],
  field_group_definitions: ['key','origin','version','active','current_revision','canonical_hash','definition','shadowed_db_version','host_session_id','created_at','updated_at'],
  field_options_definitions: ['key','origin','version','active','current_revision','canonical_hash','definition','shadowed_db_version','host_session_id','created_at','updated_at'],
  field_block_definitions: ['key','origin','version','active','current_revision','canonical_hash','definition','shadowed_db_version','host_session_id','created_at','updated_at'],
  field_value_nodes: ['node_id','entity_type','entity_id','group_key','definition_revision','field_key','path','parent_node_id','row_id','layout_key','node_kind','ordinal','is_null','value_text','value_number','value_boolean','value_date_time','value_ref','value_json','host_session_id','created_at','updated_at'],
  field_revisions: ['id','entity_type','entity_id','parent_revision_id','parent_autosave_id','kind','retention_class','definition_versions','values','block_document','created_at','created_by','source_version','host_session_id'],
  field_block_documents: ['entity_type','entity_id','version','document','definition_versions','parent_revision_id','host_session_id','updated_by','updated_at'],
} as const
type D1PublicationTable = keyof typeof d1Publications

function d1PublishNodeDeletion(ref: EntityRef, groupKey: string, retained: string, retainedCount: number) {
  const scope = sql`entity_type=${ref.entityType} AND entity_id=${ref.entityId} AND group_key=${groupKey}`
  const excluded = sql`node_id NOT IN (SELECT value FROM json_each(${retained}))`
  const statement = sql`DELETE FROM field_value_nodes WHERE ${scope} AND ${excluded} AND NOT EXISTS (
    SELECT 1 FROM field_value_nodes parent JOIN field_value_nodes child ON child.parent_node_id=parent.node_id
    WHERE parent.entity_type=${ref.entityType} AND parent.entity_id=${ref.entityId} AND parent.group_key=${groupKey}
      AND parent.node_id NOT IN (SELECT value FROM json_each(${retained}))
      AND (child.entity_type<>parent.entity_type OR child.entity_id<>parent.entity_id OR child.group_key<>parent.group_key)
  )`
  const guard = sql`SELECT CASE WHEN (SELECT COUNT(*) FROM field_value_nodes WHERE ${scope})=${retainedCount}
    AND NOT EXISTS (SELECT 1 FROM field_value_nodes WHERE ${scope} AND ${excluded})
    THEN 1 ELSE json_extract('field node replacement drift','$') END`
  return { statement, guard }
}

async function preparePublishedStagedItems(
  db: FieldsImportD1PreparationDb,
  plan: FieldsImportPlan,
  journal: Pick<FieldsImportJournal, 'staging'>,
  staged: readonly { section: FieldsImportSection; ordinal: number; item: StagedItem }[],
  principalId: string,
): Promise<readonly D1BatchItem[]> {
  const items: D1BatchItem[] = []
  const pending = new Map<D1PublicationTable, { insert: D1PublicationRow[]; update: D1PublicationRow[]; shadow: D1PublicationRow[] }>()
  const nodeChanges: { statement: SQLWrapper; guard: SQLWrapper }[] = [], replaced: (readonly [string, string, string])[] = []
  const projectClones = createPortableCloneProjector(plan.manifest.definitions.versions)
  const sessionId = journal.staging.hostSessionId
  const now = new Date().toISOString()
  function queue(table: D1PublicationTable, row: D1PublicationRow, kind: 'insert' | 'update' | 'shadow' = 'insert') {
    const writes = pending.get(table) ?? { insert: [], update: [], shadow: [] }
    writes[kind].push(row)
    pending.set(table, writes)
  }
  function push(statement: SQLWrapper, expected: number | SQLWrapper) {
    items.push(db.prepare(statement), db.prepare(typeof expected === 'number' ? d1AssertPreviousChanges(expected) : expected))
  }

  for (const { item } of inFieldsPublicationOrder(staged)) {
    if (item.action === 'skip') continue
    const after = plain(item.after, 'staged.after')
    if (item.kind === 'groupVersion' || item.kind === 'blockVersion') {
      const group = item.kind === 'groupVersion'
      queue(group ? 'field_definition_versions' : 'field_block_definition_versions', [
        boundedString(after[group ? 'groupKey' : 'blockKey'], 'staged.version.key', 128),
        positive(after.revision, 'staged.version.revision'),
        boundedString(after.canonicalHash, 'staged.version.canonicalHash', 128),
        JSON.stringify(after.definition), 'import', sessionId, dateString(after.createdAt, 'staged.version.createdAt'),
      ])
      continue
    }
    if (item.kind === 'groupCurrent' || item.kind === 'optionsPage' || item.kind === 'blockCurrent') {
      const group = item.kind === 'groupCurrent'
      const options = item.kind === 'optionsPage'
      const table = group ? 'field_group_definitions' : options ? 'field_options_definitions' : 'field_block_definitions'
      const definition = group ? after.definition as FieldGroup : options
        ? __optionsLifecycleInternals.normalizeOptionsPage(after.definition as never)
        : __fieldBlockLifecycleInternals.normalizeDefinition(after.definition as never)
      const revision = positive(after.currentRevision, 'staged.current.currentRevision')
      const canonicalHash = group ? await canonicalFieldGroupHash(definition as FieldGroup) : await fieldsRequestHash(definition)
      const before = item.before === null ? null : plain(item.before, 'staged.before')
      const prior = options ? before?.current ? plain(before.current, 'staged.options.before.current') : null : before
      if (options && !before?.version) {
        queue('field_options_definition_versions', [definition.key,revision,canonicalHash,JSON.stringify(definition),'import',sessionId,now])
      }
      if (item.action === 'shadow') {
        queue(table, [definition.key,revision,now], 'shadow')
      } else {
        const version = Number(prior?.version ?? 0) + 1
        if (!Number.isSafeInteger(version) || version < 1) fail('integrity', 'staged definition version is invalid')
        queue(table, [definition.key,'import',version,group ? (definition as FieldGroup).active : true,revision,canonicalHash,
          JSON.stringify(definition),null,sessionId,now,now], prior ? 'update' : 'insert')
      }
      continue
    }
    if (item.kind === 'entity' || item.kind === 'optionsValues') {
      const target = item.kind === 'entity' ? ref(after.sourceRef, 'staged.entity.sourceRef')
        : { entityType: 'options', entityId: boundedString(after.pageKey, 'staged.options.pageKey', 128) }
      const values = plain(after.values, 'staged.values')
      const versions = revisionsMap(after.definitionVersions, 'staged.definitionVersions')
      for (const [groupKey, value] of Object.entries(values)) {
        const sourceRevision = versions[groupKey]
        const source = plan.manifest.definitions.versions.find(entry => entry.groupKey === groupKey && entry.revision === sourceRevision)
        if (!source || !sourceRevision) fail('integrity', `missing source group definition ${groupKey}`)
        const revision = mappedRevision(plan, 'grouprev', groupKey, sourceRevision)
        const before = Array.isArray(item.before) ? item.before.map(raw => plain(raw, 'before.node')).filter(row => row.groupKey === groupKey) : []
        const byId = new Map(before.map(row => [String(row.nodeId), row]))
        const group = projectClones(source.definition)
        const sensitive = sensitiveFieldKeys(group.fields)
        const protectedIds = new Set<string>()
        for (const row of before) {
          if (!sensitive.has(String(row.fieldKey))) continue
          let cursor: Record<string, unknown> | undefined = row
          while (cursor) {
            const id = String(cursor.nodeId)
            if (protectedIds.has(id)) break
            protectedIds.add(id)
            const parent: unknown = cursor.parentNodeId
            cursor = parent == null ? undefined : byId.get(String(parent))
          }
        }
        const ids = new Map(before.map(row => [String(row.path), String(row.nodeId)]))
        const writable = importWritableGroup(group)
        const filtered = filterWritableValues(group.fields, plain(value, `staged.values.${groupKey}`))
        const encoded = encodeFieldValueNodes(writable, filtered, {
          entityType: target.entityType, entityId: target.entityId, definitionRevision: revision,
          nodeIdForPath(path) {
            const id = ids.get(path) ?? crypto.randomUUID()
            ids.set(path, id)
            return id
          },
        })
        const retained = JSON.stringify([...protectedIds])
        if (protectedIds.size) {
          nodeChanges.push({ statement: sql`UPDATE field_value_nodes SET definition_revision=${revision},host_session_id=${sessionId},
            updated_at=${now} WHERE node_id IN (SELECT value FROM json_each(${retained}))`, guard: d1AssertPreviousChanges(protectedIds.size) })
        }
        if (before.length > 0 && protectedIds.size === 0) replaced.push([target.entityType, target.entityId, groupKey])
        else if (before.length > protectedIds.size) {
          nodeChanges.push(d1PublishNodeDeletion(target, groupKey, retained, protectedIds.size))
        }
        for (const row of encoded) {
          if (protectedIds.has(row.nodeId)) continue
          queue('field_value_nodes', [row.nodeId,row.entityType,row.entityId,row.groupKey,row.definitionRevision,row.fieldKey,row.path,
            row.parentNodeId,row.rowId,row.layoutKey,row.nodeKind,row.ordinal,row.isNull,row.valueText,row.valueNumber,row.valueBoolean,
            row.valueDateTime,row.valueRef,row.valueJson,sessionId,now,now])
        }
      }
      continue
    }
    if (item.kind === 'revision') {
      const target = ref(after.sourceRef, 'staged.revision.sourceRef')
      const versions = destinationDefinitionVersions(plan, revisionsMap(after.definitionVersions, 'staged.revision.definitionVersions'))
      const document = after.blockDocument === undefined ? null
        : JSON.stringify(blockDocument(after.blockDocument,'staged.revision.blockDocument'))
      queue('field_revisions', [boundedString(after.destinationRevisionId,'staged.revision.destinationRevisionId',128), target.entityType,
        target.entityId,boundedString(after.parentRevisionKey,'staged.revision.parentRevisionKey',512),null,'revision',null,JSON.stringify(versions),
        JSON.stringify(after.values),document,dateString(after.createdAt,'staged.revision.createdAt'),
        boundedString(after.createdBySourceId,'staged.revision.createdBySourceId',512),
        String(revisionSourceVersion(after.sourceVersion,'staged.revision.sourceVersion')),sessionId])
      continue
    }
    if (item.kind === 'blockDocument') {
      const target = ref(after.sourceRef, 'staged.blockDocument.sourceRef')
      const before = item.before === null ? null : plain(item.before, 'staged.before')
      const version = Number(before?.version ?? 0) + 1
      const document = blockDocument(after.document,'staged.blockDocument.document')
      const versions = destinationDefinitionVersions(plan, revisionsMap(after.definitionVersions, 'staged.blockDocument.definitionVersions'))
      const parent = `fields-import:${plan.manifestHash.slice(0,32)}:${(await fieldsRequestHash(target)).slice(0,24)}`
      queue('field_block_documents', [target.entityType,target.entityId,version,JSON.stringify(document),JSON.stringify(versions),
        parent,sessionId,principalId,now], before ? 'update' : 'insert')
      continue
    }
    fail('integrity', `unknown staged item kind ${item.kind}`)
  }

  for (const table of Object.keys(d1Publications) as D1PublicationTable[]) {
    if (table === 'field_value_nodes') for (const { statement, guard } of [...d1DropNodes(replaced), ...nodeChanges]) push(statement, guard)
    const writes = pending.get(table)
    if (!writes) continue
    const names = d1Publications[table] as readonly string[]
    const tableName = sql.identifier(table)
    const columns = sql.join(names.map(name => sql.identifier(name)), sql`, `)
    for (const chunk of d1PublicationChunks(writes.insert)) {
      push(sql`INSERT INTO ${tableName} (${columns}) ${d1PublicationRows(names,chunk)}`, chunk.count)
    }
    if (writes.update.length) {
      const keys = table === 'field_block_documents' ? ['entity_type','entity_id'] : ['key']
      const setters = sql.join(names.filter(name => !keys.includes(name) && name !== 'created_at')
        .map(name => sql`${sql.identifier(name)}=incoming.${sql.identifier(name)}`), sql`, `)
      const equals = sql.join(keys.map(name => sql`target.${sql.identifier(name)}=incoming.${sql.identifier(name)}`), sql` AND `)
      for (const chunk of d1PublicationChunks(writes.update)) {
        push(sql`UPDATE ${tableName} AS target SET ${setters} FROM (${d1PublicationRows(names,chunk)}) incoming WHERE ${equals}`, chunk.count)
      }
    }
    for (const chunk of d1PublicationChunks(writes.shadow)) {
      const incoming = d1PublicationRows(['key','revision','updated_at'], chunk)
      push(sql`UPDATE ${tableName} AS target SET version=target.version+1,shadowed_db_version=incoming.revision,updated_at=incoming.updated_at
        FROM (${incoming}) incoming WHERE target.key=incoming.key AND target.origin='code'`, chunk.count)
    }
  }
  return Object.freeze(items)
}

/** D1 publish-import plan. The host appends effects and commits the combined batch. */
export async function preparePublishFieldsImportD1(db:FieldsImportD1PreparationDb,importId:string,command:FieldsImportCommand,registry:FieldTypeRegistry,codeRegistry:CodeFieldsRegistrySnapshot,context:FieldsContext):Promise<D1PreparedContribution<FieldsImportJournal>>{
  boundedString(importId,'importId',128)
  const scopeInput=assertD1Scope(validateCommand(command,false)),authorized=requireAuthorizedFieldsContext(context),scopePolicy=await assertScopeAuthorized(context,scopeInput),requestHash=await fieldsRequestHash({kind:'publish',importId,command,registryVersion:registry.version,codeRegistryVersion:codeRegistry.version,codeRegistryHash:codeRegistry.canonicalHash}),principal=principalScope(authorized),receipt=await readFieldsReceipt(db,command.operationId)
  if(receipt){if(receipt.kind!=='fields:import-publish'||receipt.principalScope!==principal||receipt.requestHash!==requestHash)fail('operation-conflict','operation id was already used with different input or scope');const result=receiptJournal(receipt.result);return Object.freeze({items:d1Items(await d1ImportReplayGuard(db,command.operationId,'fields:import-publish',principal,requestHash,importId,result)),result})}
  const current=await readJournal(db,importId);if(!current)fail('access-denied','import session is unavailable');const plan=current.payload.plan
  await assertPlanIdentity(plan);if(!sameScope(scopeInput,plan.scope)||command.expectedPlanId!==plan.planId||command.expectedManifestHash!==plan.manifestHash)fail('operation-conflict','publish command identity differs from import plan');if(scopePolicy!==plan.authorizationPolicyVersion)fail('access-denied','import session is unavailable');if(current.journal.state!=='staged'||current.journal.nextSection!==null||current.journal.nextOffset!==0)fail('stale-journal','import is not staged for publication');const policy=await authorizePlan(context,plan);if(policy!==plan.authorizationPolicyVersion)fail('access-denied','import session is unavailable');await assertRuntimeBindings(db,plan,registry,codeRegistry,false);await authorizeImportedDefinitions(db,plan,codeRegistry.optionsPages,context)
  const expectedVersion=commandVersion(command.expectedJournalVersion,'command.expectedJournalVersion');if(expectedVersion===null||command.expectedOffset!==0||command.expectedSection!==null||current.journal.version!==command.expectedJournalVersion)fail('stale-journal','import journal coordinate changed')
  const corpus=await readValueCorpus(db,plan.scope,true);if(await hashValueCorpus(corpus)!==plan.valueCorpusVersion)fail('stale-plan','destination value corpus changed since plan');const stagingRows=await execRows<StagingRow>(db,sql`SELECT section,ordinal,canonical_hash AS "canonicalHash",payload FROM fields_import_staging WHERE host_session_id=${current.journal.staging.hostSessionId} AND section<>${FILE_SECTION} ORDER BY section,ordinal`),stagedRaw=await readVerifiedStaging(db,current.journal,plan,stagingRows),blocks=blocksOfImport(db,plan,codeRegistry),staged=[] as {section:FieldsImportSection;ordinal:number;item:StagedItem}[];for(const row of stagedRaw)staged.push({...row,item:await normalizeStagedForPublish(db,plan,row.item,registry,blocks,context,true)});await assertMayChangeReadOnly(db,plan,staged,registry,context,'publish');const predicted=await hashValueCorpus(await publishedFieldsCorpus(corpus,current.journal,plan,staged)),nextVersion=expectedVersion+1,result:FieldsImportJournal=Object.freeze({...current.journal,version:String(nextVersion),state:'published',nextSection:null,nextOffset:0}),payload:PersistedImportPayload=Object.freeze({...current.payload,publishedValueCorpusVersion:predicted}),retainedJournalPayloadBytes=retainedPayloadBytes(current.row.payload),now=new Date().toISOString(),stagingIdentities=await readVerifiedStagingPrefix(db,current.journal,plan,stagingRows)
  const unchanged=d1Unchanged([...d1CorpusRows(corpus),d1StagedRows(current.journal,stagingIdentities),...d1NodesBefore(staged)]),resultBytes=JSON.stringify(result),payloadBytes=JSON.stringify(payload.fileParts===undefined?payload:withoutFile(payload)),journal=db.prepare(sql`UPDATE fields_import_journal SET version=version+1,state='published',next_section=NULL,next_offset=0,payload=${payloadBytes},high_water_mark=${predicted},updated_at=${now} WHERE import_id=${importId} AND host_session_id=${current.journal.staging.hostSessionId} AND version=${expectedVersion} AND state='staged' AND next_section IS NULL AND next_offset=0 AND plan_hash=${plan.planId} AND manifest_hash=${plan.manifestHash} AND payload=${retainedJournalPayloadBytes} AND ${unchanged.where}`),mutations=await preparePublishedStagedItems(db,plan,current.journal,staged,authorized.actor.userId),committed=db.prepare(sql`INSERT INTO fields_operation_receipts (operation_id,kind,principal_scope,request_hash,result,created_at) VALUES (${command.operationId},'fields:import-publish',${principal},${requestHash},CASE WHEN EXISTS (SELECT 1 FROM fields_import_journal WHERE import_id=${importId} AND host_session_id=${current.journal.staging.hostSessionId} AND version=${nextVersion} AND state='published' AND next_section IS NULL AND next_offset=0 AND plan_hash=${plan.planId} AND manifest_hash=${plan.manifestHash} AND payload=${payloadBytes} AND high_water_mark=${predicted}) THEN ${resultBytes} ELSE json_extract('not-json','$') END,${now})`)
  return boundedD1Contribution(d1Items(journal,...unchanged.more.map((statement)=>db.prepare(statement)),...mutations,committed),result)
}

export async function publishFieldsImport(
  tx:FieldsTransaction,
  importId:string,
  command:FieldsImportCommand,
  registry:FieldTypeRegistry,
  codeRegistry:CodeFieldsRegistrySnapshot,
  context:FieldsContext,
  onChange?:OnFieldsImportChange,
):Promise<FieldsImportJournal>{
  assertActiveFieldsTransaction(tx)
  // Saving a value and changing a definition wait here, as they do for each other.
  await inTurn(tx,'definitions')
  boundedString(importId,'importId',128)
  const scope=validateCommand(command,false),authorized=requireAuthorizedFieldsContext(context),scopePolicy=await assertScopeAuthorized(context,scope)
  const requestHash=await fieldsRequestHash({kind:'publish',importId,command,registryVersion:registry.version,codeRegistryVersion:codeRegistry.version,codeRegistryHash:codeRegistry.canonicalHash})
  const receipt=await readFieldsReceipt(tx,command.operationId)
  if(receipt){assertReceiptReplay(receipt,{kind:'fields:import-publish',context:authorized,requestHash});return receiptJournal(receipt.result)}

  const current=await readJournal(tx,importId)
  if(!current)fail('access-denied','import session is unavailable')
  const plan=current.payload.plan
  await assertPlanIdentity(plan)
  if(!sameScope(scope,plan.scope)||command.expectedPlanId!==plan.planId||command.expectedManifestHash!==plan.manifestHash)fail('operation-conflict','publish command identity differs from import plan')
  if(scopePolicy!==plan.authorizationPolicyVersion)fail('access-denied','import session is unavailable')
  if(current.journal.state!=='staged'||current.journal.nextSection!==null||current.journal.nextOffset!==0)fail('stale-journal','import is not staged for publication')
  const policy=await authorizePlan(context,plan)
  if(policy!==plan.authorizationPolicyVersion)fail('access-denied','import session is unavailable')
  await assertRuntimeBindings(tx,plan,registry,codeRegistry,true)
  await authorizeImportedDefinitions(tx,plan,codeRegistry.optionsPages,context)

  const nextVersion=await casJournal(tx,current,command,{state:'published',section:null,offset:0})
  const staged=await readVerifiedStaging(tx,current.journal,plan),blocks=blocksOfImport(tx,plan,codeRegistry)
  await assertMayChangeReadOnly(tx,plan,staged,registry,context,'publish')
  for(const entry of staged)await applyStagedItem(tx,plan,current.journal.staging.hostSessionId,entry.item,authorized.actor.userId,registry,blocks,context)
  const publishedValueCorpusVersion=await valueCorpusVersion(tx,plan.scope),payload:PersistedImportPayload=Object.freeze({plan,publishedValueCorpusVersion})
  await tx.execute(sql`UPDATE fields_import_journal SET payload=${JSON.stringify(payload)},high_water_mark=${publishedValueCorpusVersion},updated_at=${new Date().toISOString()} WHERE import_id=${importId} AND version=${nextVersion}`)
  const journal:FieldsImportJournal=Object.freeze({...current.journal,version:String(nextVersion),state:'published',nextSection:null,nextOffset:0})
  await emitImportEvent(tx,onChange,importEvent('published',command.operationId,journal,plan,authorized.actor.userId))
  await writeFieldsReceipt(tx,{operationId:command.operationId,kind:'fields:import-publish',context:authorized,requestHash,result:journalStorage(journal)})
  return journal
}

/** D1 staged-rollback plan. The host appends effects and commits the combined batch. */
export async function prepareRollbackFieldsImportD1(
  db:FieldsImportD1PreparationDb,
  importId:string,
  command:FieldsImportCommand,
  registry:FieldTypeRegistry,
  codeRegistry:CodeFieldsRegistrySnapshot,
  context:FieldsContext,
):Promise<D1PreparedContribution<FieldsImportJournal>>{
  boundedString(importId,'importId',128)
  const scopeInput=assertD1Scope(validateCommand(command,false)),authorized=requireAuthorizedFieldsContext(context),scopePolicy=await assertScopeAuthorized(context,scopeInput)
  const requestHash=await fieldsRequestHash({kind:'rollback',importId,command,registryVersion:registry.version,codeRegistryVersion:codeRegistry.version,codeRegistryHash:codeRegistry.canonicalHash}),principal=principalScope(authorized)
  const receipt=await readFieldsReceipt(db,command.operationId)
  if(receipt){
    if(receipt.kind!=='fields:import-rollback'||receipt.principalScope!==principal||receipt.requestHash!==requestHash)fail('operation-conflict','operation id was already used with different input or scope')
    const result=receiptJournal(receipt.result)
    if(result.importId!==importId||result.planId!==command.expectedPlanId||result.manifestHash!==command.expectedManifestHash||!sameScope(result.scope,scopeInput))fail('operation-conflict','persisted rollback result differs from requested import')
    return Object.freeze({items:d1Items(await d1ImportReplayGuard(db,command.operationId,'fields:import-rollback',principal,requestHash,importId,result)),result})
  }
  const current=await readJournal(db,importId)
  if(!current)fail('access-denied','import session is unavailable')
  const plan=current.payload.plan
  await assertPlanIdentity(plan)
  if(!sameScope(scopeInput,plan.scope)||command.expectedPlanId!==plan.planId||command.expectedManifestHash!==plan.manifestHash)fail('operation-conflict','rollback command identity differs from import plan')
  if(scopePolicy!==plan.authorizationPolicyVersion)fail('access-denied','import session is unavailable')
  if(!['planned','applying','staged'].includes(current.journal.state))fail('stale-journal','published or terminal imports cannot use staged rollback')
  const policy=await authorizePlan(context,plan)
  if(policy!==plan.authorizationPolicyVersion)fail('access-denied','import session is unavailable')
  await assertRuntimeBindings(db,plan,registry,codeRegistry,false)
  const expectedVersion=commandVersion(command.expectedJournalVersion,'command.expectedJournalVersion')
  if(expectedVersion===null||command.expectedOffset===null||current.journal.version!==command.expectedJournalVersion||current.journal.nextSection!==command.expectedSection||current.journal.nextOffset!==command.expectedOffset)fail('stale-journal','import journal coordinate changed')
  const stagingIdentities=await readVerifiedStagingPrefix(db,current.journal,plan),unchanged=d1Unchanged([d1StagedRows(current.journal,stagingIdentities)]),nextVersion=expectedVersion+1
  const result:FieldsImportJournal=Object.freeze({...current.journal,version:String(nextVersion),state:'rolledBack',nextSection:null,nextOffset:0})
  const now=new Date().toISOString(),sectionPredicate=command.expectedSection===null?sql`next_section IS NULL`:sql`next_section=${command.expectedSection}`,payloadBytes=retainedPayloadBytes(current.row.payload)
  const pending=db.prepare(sql`INSERT INTO fields_operation_receipts (operation_id,kind,principal_scope,request_hash,result,created_at) SELECT ${command.operationId},'fields:import-rollback',${principal},${requestHash},${JSON.stringify({pending:true})},${now} WHERE ${unchanged.where}`)
  const pendingGuard=db.prepare(d1AssertPreviousChanges(1))
  const journal=db.prepare(sql`UPDATE fields_import_journal SET version=version+1,state='rolledBack',next_section=NULL,next_offset=0,updated_at=${now} WHERE import_id=${importId} AND host_session_id=${current.journal.staging.hostSessionId} AND version=${expectedVersion} AND state=${current.journal.state} AND ${sectionPredicate} AND next_offset=${command.expectedOffset} AND plan_hash=${plan.planId} AND manifest_hash=${plan.manifestHash} AND payload=${payloadBytes}`)
  const journalGuard=db.prepare(d1AssertPreviousChanges(1))
  // The file stays, because the journal still belongs to it.
  const cleanup=db.prepare(sql`DELETE FROM fields_import_staging WHERE host_session_id=${current.journal.staging.hostSessionId} AND section<>${FILE_SECTION}`)
  const cleanupGuard=db.prepare(d1AssertPreviousChanges(stagingIdentities.length))
  const complete=db.prepare(sql`UPDATE fields_operation_receipts SET result=${JSON.stringify(result)} WHERE operation_id=${command.operationId} AND kind='fields:import-rollback' AND principal_scope=${principal} AND request_hash=${requestHash} AND json(result)=json(${JSON.stringify({pending:true})})`)
  const completeGuard=db.prepare(d1AssertPreviousChanges(1))
  return boundedD1Contribution(d1Items(pending,pendingGuard,...unchanged.more.map((statement)=>db.prepare(statement)),journal,journalGuard,cleanup,cleanupGuard,complete,completeGuard),result)
}

export async function rollbackFieldsImport(
  tx:FieldsTransaction,
  importId:string,
  command:FieldsImportCommand,
  registry:FieldTypeRegistry,
  codeRegistry:CodeFieldsRegistrySnapshot,
  context:FieldsContext,
  onChange?:OnFieldsImportChange,
):Promise<FieldsImportJournal>{
  assertActiveFieldsTransaction(tx)
  boundedString(importId,'importId',128)
  const scope=validateCommand(command,false),authorized=requireAuthorizedFieldsContext(context),scopePolicy=await assertScopeAuthorized(context,scope)
  const requestHash=await fieldsRequestHash({kind:'rollback',importId,command,registryVersion:registry.version,codeRegistryVersion:codeRegistry.version,codeRegistryHash:codeRegistry.canonicalHash})
  const receipt=await readFieldsReceipt(tx,command.operationId)
  if(receipt){assertReceiptReplay(receipt,{kind:'fields:import-rollback',context:authorized,requestHash});return receiptJournal(receipt.result)}
  const current=await readJournal(tx,importId)
  if(!current)fail('access-denied','import session is unavailable')
  const plan=current.payload.plan
  await assertPlanIdentity(plan)
  if(!sameScope(scope,plan.scope)||command.expectedPlanId!==plan.planId||command.expectedManifestHash!==plan.manifestHash)fail('operation-conflict','rollback command identity differs from import plan')
  if(scopePolicy!==plan.authorizationPolicyVersion)fail('access-denied','import session is unavailable')
  if(!['planned','applying','staged'].includes(current.journal.state))fail('stale-journal','published or terminal imports cannot use staged rollback')
  const policy=await authorizePlan(context,plan)
  if(policy!==plan.authorizationPolicyVersion)fail('access-denied','import session is unavailable')
  await assertRuntimeBindings(tx,plan,registry,codeRegistry,false)
  const nextVersion=await casJournal(tx,current,command,{state:'rolledBack',section:null,offset:0})
  await tx.execute(sql`DELETE FROM fields_import_staging WHERE host_session_id=${current.journal.staging.hostSessionId}`)
  const journal:FieldsImportJournal=Object.freeze({...current.journal,version:String(nextVersion),state:'rolledBack',nextSection:null,nextOffset:0})
  await emitImportEvent(tx,onChange,importEvent('rolledBack',command.operationId,journal,plan,authorized.actor.userId))
  await writeFieldsReceipt(tx,{operationId:command.operationId,kind:'fields:import-rollback',context:authorized,requestHash,result:journalStorage(journal)})
  return journal
}

async function stagingBeforeImageHash(entries:readonly {section:FieldsImportSection;ordinal:number;item:StagedItem}[]):Promise<string>{
  return fieldsRequestHash(entries.map((entry)=>({section:entry.section,ordinal:entry.ordinal,kind:entry.item.kind,action:entry.item.action,before:entry.item.before})))
}
export async function planPublishedFieldsImportReverse(
  tx:FieldsReader,
  importId:string,
  scopeInput:FieldsImportScope,
  registry:FieldTypeRegistry,
  codeRegistry:CodeFieldsRegistrySnapshot,
  context:FieldsContext,
):Promise<FieldsPublishedReversePlan>{
  boundedString(importId,'importId',128)
  const scope=normalizeScope(scopeInput),authorizationPolicyVersion=await assertScopeAuthorized(context,scope)
  const current=await readJournal(tx,importId)
  if(!current)fail('access-denied','import session is unavailable')
  const plan=current.payload.plan
  await assertPlanIdentity(plan)
  if(!sameScope(scope,plan.scope))fail('access-denied','import session is unavailable')
  if(current.journal.state!=='published')fail('stale-journal','import is not published')
  await authorizePlan(context,plan)
  await assertRuntimeBindings(tx,plan,registry,codeRegistry,false)
  const publishedValueCorpusVersion=current.payload.publishedValueCorpusVersion
  if(!publishedValueCorpusVersion)fail('integrity','published import has no corpus version')
  const published = await readValueCorpus(tx, scope)
  if(await hashValueCorpus(published)!==publishedValueCorpusVersion)fail('stale-plan','published corpus changed after import')
  const staged=await readVerifiedStaging(tx,current.journal,plan),beforeImageHash=await stagingBeforeImageHash(staged)
  await authorizeReversedDefinitions(tx,staged,current.journal.staging.hostSessionId,codeRegistry.optionsPages,context)
  assertPortableCloneSourcesRetained(published, restoredFieldsCorpusSnapshot(published, staged), registry)
  await assertUnusedOutside(tx,staged,scope)
  const material={importId,originalPlanId:plan.planId,manifestHash:plan.manifestHash,publishedValueCorpusVersion,beforeImageHash,counts:plan.counts,scope,requiredAuthority:plan.requiredAuthority,authorizationPolicyVersion,registryVersion:registry.version,codeRegistryVersion:codeRegistry.version,codeRegistryHash:codeRegistry.canonicalHash}
  return Object.freeze({reversePlanId:await fieldsRequestHash(material),importId,originalPlanId:plan.planId,manifestHash:plan.manifestHash,publishedValueCorpusVersion,beforeImageHash,counts:plan.counts,scope,requiredAuthority:plan.requiredAuthority,authorizationPolicyVersion})
}

async function restoreCurrentRow(tx:FieldsTransaction,table:'group'|'options'|'block',before:Record<string,unknown>|null,key:string,sessionId:string):Promise<void>{
  if(!before){
    if(table==='group')await tx.execute(sql`DELETE FROM field_group_definitions WHERE key=${key} AND host_session_id=${sessionId}`)
    else if(table==='options')await tx.execute(sql`DELETE FROM field_options_definitions WHERE key=${key} AND host_session_id=${sessionId}`)
    else await tx.execute(sql`DELETE FROM field_block_definitions WHERE key=${key} AND host_session_id=${sessionId}`)
    return
  }
  const version=Number(before.version),active=bool(before.active,'before.active'),currentRevision=positive(before.currentRevision,'before.currentRevision'),canonicalHash=boundedString(before.canonicalHash,'before.canonicalHash',128),origin=boundedString(before.origin,'before.origin',16),definition=before.definition,shadowed=before.shadowedDbVersion===null||before.shadowedDbVersion===undefined?null:Number(before.shadowedDbVersion),hostSession=before.hostSessionId===null||before.hostSessionId===undefined?null:String(before.hostSessionId),updatedAt=dateString(before.updatedAt,'before.updatedAt')
  if(!['code','db','import'].includes(origin)||!Number.isSafeInteger(version)||version<1||(shadowed!==null&&(!Number.isSafeInteger(shadowed)||shadowed<1)))fail('integrity','definition before-image is invalid')
  if(table==='group')await tx.execute(sql`UPDATE field_group_definitions SET origin=${origin},version=${version},active=${active},current_revision=${currentRevision},canonical_hash=${canonicalHash},definition=${storedJsonText(definition,'before.definition')},shadowed_db_version=${shadowed},host_session_id=${hostSession},updated_at=${updatedAt} WHERE key=${key}`)
  else if(table==='options')await tx.execute(sql`UPDATE field_options_definitions SET origin=${origin},version=${version},active=${active},current_revision=${currentRevision},canonical_hash=${canonicalHash},definition=${storedJsonText(definition,'before.definition')},shadowed_db_version=${shadowed},host_session_id=${hostSession},updated_at=${updatedAt} WHERE key=${key}`)
  else await tx.execute(sql`UPDATE field_block_definitions SET origin=${origin},version=${version},active=${active},current_revision=${currentRevision},canonical_hash=${canonicalHash},definition=${storedJsonText(definition,'before.definition')},shadowed_db_version=${shadowed},host_session_id=${hostSession},updated_at=${updatedAt} WHERE key=${key}`)
}
async function restoreNodeRows(tx:FieldsTransaction,refValue:EntityRef,groups:readonly string[],before:FieldStorageValue|null):Promise<void>{
  if(groups.length)await tx.execute(sql`DELETE FROM field_value_nodes WHERE entity_type=${refValue.entityType} AND entity_id=${refValue.entityId} AND group_key IN (${sql.join(groups.map((group)=>sql`${group}`),sql`, `)})`)
  if(!Array.isArray(before))return
  for(const raw of before){const row=plain(raw,'before.node'),valueJson=row.valueJson===null||row.valueJson===undefined?null:storedJsonText(row.valueJson,'before.node.valueJson'),legacy=row.legacySourceIds===null||row.legacySourceIds===undefined?null:storedJsonText(row.legacySourceIds,'before.node.legacySourceIds'),createdAt=dateString(row.createdAt,'before.node.createdAt'),updatedAt=dateString(row.updatedAt,'before.node.updatedAt');await tx.execute(sql`INSERT INTO field_value_nodes (node_id,entity_type,entity_id,group_key,definition_revision,field_key,path,parent_node_id,row_id,layout_key,node_kind,ordinal,is_null,value_text,value_number,value_boolean,value_date_time,value_ref,value_json,legacy_source_ids,legacy_source_hash,host_session_id,created_at,updated_at) VALUES (${boundedString(row.nodeId,'before.node.nodeId',128)},${boundedString(row.entityType,'before.node.entityType',256)},${boundedString(row.entityId,'before.node.entityId',512)},${boundedString(row.groupKey,'before.node.groupKey',128)},${positive(row.definitionRevision,'before.node.definitionRevision')},${boundedString(row.fieldKey,'before.node.fieldKey',256)},${boundedString(row.path,'before.node.path',8192)},${row.parentNodeId===null?null:String(row.parentNodeId)},${row.rowId===null?null:String(row.rowId)},${row.layoutKey===null?null:String(row.layoutKey)},${boundedString(row.nodeKind,'before.node.nodeKind',32)},${Number(row.ordinal)},${Boolean(row.isNull)},${row.valueText===null?null:String(row.valueText)},${row.valueNumber===null?null:String(row.valueNumber)},${row.valueBoolean===null?null:Boolean(row.valueBoolean)},${row.valueDateTime===null?null:String(row.valueDateTime)},${row.valueRef===null?null:String(row.valueRef)},${valueJson},${legacy},${row.legacySourceHash===null?null:String(row.legacySourceHash)},${row.hostSessionId===null||row.hostSessionId===undefined?null:String(row.hostSessionId)},${createdAt},${updatedAt})`)}
}

async function reverseStagedItem(tx:FieldsTransaction,sessionId:string,staged:StagedItem):Promise<void>{
  if(staged.action==='skip')return
  const after=plain(staged.after,'staged.after')
  if(staged.kind==='groupVersion'){
    await tx.execute(sql`DELETE FROM field_definition_versions WHERE group_key=${boundedString(after.groupKey,'staged.groupVersion.groupKey',128)} AND revision=${positive(after.revision,'staged.groupVersion.revision')} AND origin='import' AND host_session_id=${sessionId}`);return
  }
  if(staged.kind==='groupCurrent'){
    const definition=plain(after.definition,'staged.groupCurrent.definition');await restoreCurrentRow(tx,'group',staged.before===null?null:plain(staged.before,'staged.groupCurrent.before'),boundedString(definition.key,'staged.groupCurrent.key',128),sessionId);return
  }
  if(staged.kind==='optionsPage'){
    const definition=plain(after.definition,'staged.optionsPage.definition'),key=boundedString(definition.key,'staged.optionsPage.key',128),revision=positive(after.currentRevision,'staged.optionsPage.currentRevision'),bundle=staged.before===null?null:plain(staged.before,'staged.optionsPage.before'),versionBefore=bundle&&bundle.version?plain(bundle.version,'staged.optionsPage.before.version'):null,currentBefore=bundle&&bundle.current?plain(bundle.current,'staged.optionsPage.before.current'):null
    if(!versionBefore)await tx.execute(sql`DELETE FROM field_options_definition_versions WHERE options_key=${key} AND revision=${revision} AND origin='import' AND host_session_id=${sessionId}`)
    await restoreCurrentRow(tx,'options',currentBefore,key,sessionId);return
  }
  if(staged.kind==='blockVersion'){
    await tx.execute(sql`DELETE FROM field_block_definition_versions WHERE block_key=${boundedString(after.blockKey,'staged.blockVersion.blockKey',128)} AND revision=${positive(after.revision,'staged.blockVersion.revision')} AND origin='import' AND host_session_id=${sessionId}`);return
  }
  if(staged.kind==='blockCurrent'){
    const definition=plain(after.definition,'staged.blockCurrent.definition');await restoreCurrentRow(tx,'block',staged.before===null?null:plain(staged.before,'staged.blockCurrent.before'),boundedString(definition.key,'staged.blockCurrent.key',128),sessionId);return
  }
  if(staged.kind==='entity'){
    const refValue=ref(after.sourceRef,'staged.entity.sourceRef'),values=plain(after.values,'staged.entity.values');await restoreNodeRows(tx,refValue,Object.keys(values),staged.before);return
  }
  if(staged.kind==='optionsValues'){
    const pageKey=boundedString(after.pageKey,'staged.options.pageKey',128),values=plain(after.values,'staged.options.values');await restoreNodeRows(tx,{entityType:'options',entityId:pageKey},Object.keys(values),staged.before);return
  }
  if(staged.kind==='revision'){
    const id=boundedString(after.destinationRevisionId,'staged.revision.destinationRevisionId',128);if(staged.before===null)await tx.execute(sql`DELETE FROM field_revisions WHERE id=${id} AND host_session_id=${sessionId}`);return
  }
  if(staged.kind==='blockDocument'){
    const refValue=ref(after.sourceRef,'staged.blockDocument.sourceRef')
    if(staged.before===null){await tx.execute(sql`DELETE FROM field_block_documents WHERE entity_type=${refValue.entityType} AND entity_id=${refValue.entityId} AND host_session_id=${sessionId}`);return}
    const before=plain(staged.before,'staged.blockDocument.before'),document=storedJsonText(before.document,'before.block.document'),definitionVersions=storedJsonText(before.definitionVersions,'before.block.definitionVersions'),hostSession=before.hostSessionId===null||before.hostSessionId===undefined?null:String(before.hostSessionId)
    await tx.execute(sql`INSERT INTO field_block_documents (entity_type,entity_id,version,document,definition_versions,parent_revision_id,host_session_id,updated_by,updated_at) VALUES (${boundedString(before.entityType,'before.block.entityType',256)},${boundedString(before.entityId,'before.block.entityId',512)},${positive(before.version,'before.block.version')},${document},${definitionVersions},${boundedString(before.parentRevisionId,'before.block.parentRevisionId',512)},${hostSession},${boundedString(before.updatedBy,'before.block.updatedBy',512)},${dateString(before.updatedAt,'before.block.updatedAt')}) ON CONFLICT (entity_type,entity_id) DO UPDATE SET version=EXCLUDED.version,document=EXCLUDED.document,definition_versions=EXCLUDED.definition_versions,parent_revision_id=EXCLUDED.parent_revision_id,host_session_id=EXCLUDED.host_session_id,updated_by=EXCLUDED.updated_by,updated_at=EXCLUDED.updated_at`);return
  }
  fail('integrity',`unknown staged item kind ${staged.kind}`)
}

function restoredFieldsCorpusSnapshot(published:FieldsValueCorpusSnapshot,staged:readonly {item:StagedItem}[]):FieldsValueCorpusSnapshot{
  const corpus=changingCorpus(published)
  for(const {item} of [...staged].reverse()){
    if(item.action==='skip')continue
    const after=plain(item.after,'staged.after')
    if(item.kind==='groupVersion'){corpus.groupVersions.drop(CORPUS_KEYS.groupVersions(after));continue}
    if(item.kind==='blockVersion'){corpus.blockVersions.drop(CORPUS_KEYS.blockVersions(after));continue}
    if(item.kind==='groupCurrent'||item.kind==='blockCurrent'){
      const part=item.kind==='groupCurrent'?corpus.groups:corpus.blocks
      if(item.before===null)part.drop(String(plain(after.definition,'staged.definition').key));else part.put(canonicalCurrentDefinitionRow(plain(item.before,'staged.before'),item.kind))
      continue
    }
    if(item.kind==='optionsPage'){
      const key=String(plain(after.definition,'staged.definition').key),bundle=item.before===null?null:plain(item.before,'staged.before')
      if(bundle?.current)corpus.options.put(canonicalCurrentDefinitionRow(plain(bundle.current,'staged.before.current'),'options'));else corpus.options.drop(key)
      if(!bundle?.version)corpus.optionVersions.drop(`${key}@${after.currentRevision}`)
      continue
    }
    if(item.kind==='entity'||item.kind==='optionsValues'){
      const target=item.kind==='entity'?ref(after.sourceRef,'staged.sourceRef'):{entityType:'options',entityId:String(after.pageKey)},before=Array.isArray(item.before)?item.before.map((raw)=>plain(raw,'staged.before.node')):[]
      for(const groupKey of Object.keys(plain(after.values,'staged.values')))corpus.setNodes(target,groupKey,before.filter((row)=>row.groupKey===groupKey).map(canonicalNodeRow))
      continue
    }
    if(item.kind==='revision'){corpus.revisions.drop(String(after.destinationRevisionId));continue}
    if(item.kind==='blockDocument'){
      if(item.before===null)corpus.documents.drop(CORPUS_KEYS.documents(plain(after.sourceRef,'staged.sourceRef')));else corpus.documents.put(canonicalDocumentRow(plain(item.before,'staged.before.document')))
      continue
    }
    fail('integrity',`unknown staged item kind ${item.kind}`)
  }
  return corpus.snapshot()
}

function assertPortableCloneSourcesRetained(before: FieldsValueCorpusSnapshot, after: FieldsValueCorpusSnapshot,
  registry: FieldTypeRegistry): void {
  const identities = (rows: readonly FieldStorageValue[]) => new Set(rows.map(raw => {
    const row = plain(raw, 'group version')
    return cloneSourceKey({ groupKey: String(row.groupKey), canonicalHash: String(row.canonicalHash) })
  }))
  const retained = identities(after.groupVersions)
  const removed = new Set([...identities(before.groupVersions)].filter(identity => !retained.has(identity)))
  if (!removed.size) return
  for (const raw of [...after.groups, ...after.groupVersions]) {
    const { definition } = plain(raw, 'group definition')
    if (JSON.stringify(definition).includes('@sha256:') && portableClonePins(parseImportGroup(definition, registry))
      .some(pin => removed.has(cloneSourceKey(pin)))) fail('stale-plan', 'published reverse would remove a retained clone source')
  }
}

async function assertUnusedOutside(db:FieldsReader,staged:readonly {item:StagedItem}[],scope:FieldsImportScope):Promise<SQL>{
  const versions=staged.flatMap(({item}):VersionName[]=>{
    if(item.action==='skip')return []
    const after=plain(item.after,'staged.after')
    if(item.kind==='groupVersion')return [`group:${boundedString(after.groupKey,'staged.groupVersion.groupKey',128)}@${positive(after.revision,'staged.groupVersion.revision')}`]
    return item.kind==='blockVersion'?[`block:${boundedString(after.blockKey,'staged.blockVersion.blockKey',128)}@${positive(after.revision,'staged.blockVersion.revision')}`]:[]
  })
  const {use,unchanged}=await findUseOutside(db,versions,scope.entityTypes)
  if(use)fail('stale-plan',`${use.version} came with this import, and ${use.by} was saved with it since`)
  return unchanged
}

const D1_RESTORED_NODE=[...d1Publications.field_value_nodes,'legacy_source_ids','legacy_source_hash'] as const
/** A row of `field_value_nodes` as it was, in the order of `D1_RESTORED_NODE`. */
function d1RestoredNode(row:Record<string,unknown>):D1PublicationRow{
  const text=(value:unknown)=>value==null?null:String(value)
  return [String(row.nodeId),String(row.entityType),String(row.entityId),String(row.groupKey),Number(row.definitionRevision),String(row.fieldKey),String(row.path),text(row.parentNodeId),text(row.rowId),text(row.layoutKey),String(row.nodeKind),Number(row.ordinal),Boolean(row.isNull),text(row.valueText),text(row.valueNumber),row.valueBoolean==null?null:Boolean(row.valueBoolean),text(row.valueDateTime),text(row.valueRef),row.valueJson==null?null:storedJsonText(row.valueJson,'before.valueJson'),text(row.hostSessionId),dateString(row.createdAt,'before.createdAt'),dateString(row.updatedAt,'before.updatedAt'),row.legacySourceIds==null?null:storedJsonText(row.legacySourceIds,'before.legacySourceIds'),text(row.legacySourceHash)]
}
async function prepareReversedStagedItems(db:FieldsImportD1PreparationDb,journal:Pick<FieldsImportJournal,'staging'>,staged:readonly {item:StagedItem}[]):Promise<readonly D1BatchItem[]>{
  const items:D1BatchItem[]=[],sessionId=journal.staging.hostSessionId,push=(statement:SQLWrapper,expected=1)=>{items.push(db.prepare(statement),db.prepare(d1AssertPreviousChanges(expected)))}
  const replaced:(readonly [string,string,string])[]=[],restoredNodes:D1PublicationRow[]=[],revisions:string[]=[],newDocuments:(readonly [string,string])[]=[],documents:D1PublicationRow[]=[]
  for(const {item} of [...staged].reverse()){
    if(item.action==='skip')continue
    const after=plain(item.after,'staged.after')
    if(item.kind==='groupVersion'){push(sql`DELETE FROM field_definition_versions WHERE group_key=${boundedString(after.groupKey,'staged.groupVersion.groupKey',128)} AND revision=${positive(after.revision,'staged.groupVersion.revision')} AND origin='import' AND host_session_id=${sessionId}`);continue}
    if(item.kind==='blockVersion'){push(sql`DELETE FROM field_block_definition_versions WHERE block_key=${boundedString(after.blockKey,'staged.blockVersion.blockKey',128)} AND revision=${positive(after.revision,'staged.blockVersion.revision')} AND origin='import' AND host_session_id=${sessionId}`);continue}
    if(item.kind==='groupCurrent'||item.kind==='blockCurrent'){
      const table=item.kind==='groupCurrent'?'field_group_definitions':'field_block_definitions',key=boundedString(plain(after.definition,'staged.definition').key,'staged.definition.key',128),before=item.before===null?null:plain(item.before,'staged.before')
      const name=sql.identifier(table)
      if(!before)push(sql`DELETE FROM ${name} WHERE key=${key} AND host_session_id=${sessionId}`)
      else push(sql`UPDATE ${name} SET origin=${String(before.origin)},version=${Number(before.version)},active=${corpusNullableBoolean(before.active,'before.active')===true},current_revision=${positive(before.currentRevision,'before.currentRevision')},canonical_hash=${boundedString(before.canonicalHash,'before.canonicalHash',128)},definition=${storedJsonText(before.definition,'before.definition')},shadowed_db_version=${before.shadowedDbVersion==null?null:Number(before.shadowedDbVersion)},host_session_id=${before.hostSessionId==null?null:String(before.hostSessionId)},updated_at=${dateString(before.updatedAt,'before.updatedAt')} WHERE key=${key}`);continue
    }
    if(item.kind==='optionsPage'){
      const key=boundedString(plain(after.definition,'staged.definition').key,'staged.definition.key',128),bundle=item.before===null?null:plain(item.before,'staged.before'),version=bundle?.version?plain(bundle.version,'staged.before.version'):null,current=bundle?.current?plain(bundle.current,'staged.before.current'):null
      if(!version)push(sql`DELETE FROM field_options_definition_versions WHERE options_key=${key} AND revision=${positive(after.currentRevision,'staged.currentRevision')} AND origin='import' AND host_session_id=${sessionId}`)
      if(!current)push(sql`DELETE FROM field_options_definitions WHERE key=${key} AND host_session_id=${sessionId}`)
      else push(sql`UPDATE field_options_definitions SET origin=${String(current.origin)},version=${Number(current.version)},active=${corpusNullableBoolean(current.active,'before.active')===true},current_revision=${positive(current.currentRevision,'before.currentRevision')},canonical_hash=${boundedString(current.canonicalHash,'before.canonicalHash',128)},definition=${storedJsonText(current.definition,'before.definition')},shadowed_db_version=${current.shadowedDbVersion==null?null:Number(current.shadowedDbVersion)},host_session_id=${current.hostSessionId==null?null:String(current.hostSessionId)},updated_at=${dateString(current.updatedAt,'before.updatedAt')} WHERE key=${key}`)
      continue
    }
    if(item.kind==='entity'||item.kind==='optionsValues'){
      const target=item.kind==='entity'?ref(after.sourceRef,'staged.sourceRef'):{entityType:'options',entityId:boundedString(after.pageKey,'staged.pageKey',128)}
      for(const group of Object.keys(plain(after.values,'staged.values')))replaced.push([target.entityType,target.entityId,group])
      for(const raw of Array.isArray(item.before)?item.before:[])restoredNodes.push(d1RestoredNode(plain(raw,'staged.before.node')))
      continue
    }
    if(item.kind==='revision'){revisions.push(boundedString(after.destinationRevisionId,'staged.destinationRevisionId',128));continue}
    if(item.kind==='blockDocument'){
      const target=ref(after.sourceRef,'staged.sourceRef'),before=item.before===null?null:plain(item.before,'staged.before.document')
      if(!before)newDocuments.push([target.entityType,target.entityId])
      else documents.push([target.entityType,target.entityId,positive(before.version,'before.version'),storedJsonText(before.document,'before.document'),storedJsonText(before.definitionVersions,'before.definitionVersions'),String(before.parentRevisionId),before.hostSessionId==null?null:String(before.hostSessionId),String(before.updatedBy),dateString(before.updatedAt,'before.updatedAt')])
      continue
    }
    fail('integrity',`unknown staged item kind ${item.kind}`)
  }
  // All of a kind together, because a batch takes a limited number of statements.
  for(const part of byBytes(revisions,D1_JSON_BYTES))push(sql`DELETE FROM field_revisions WHERE id IN (SELECT value FROM json_each(${JSON.stringify(part)})) AND host_session_id=${sessionId}`,part.length)
  for(const part of byBytes(newDocuments,D1_JSON_BYTES))push(sql`DELETE FROM field_block_documents WHERE (entity_type,entity_id) IN (SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(${JSON.stringify(part)})) AND host_session_id=${sessionId}`,part.length)
  const documentColumns=d1Publications.field_block_documents,documentSetters=sql.join(documentColumns.slice(2).map((name)=>sql`${sql.identifier(name)}=incoming.${sql.identifier(name)}`),sql`, `)
  for(const chunk of d1PublicationChunks(documents))push(sql`UPDATE field_block_documents AS target SET ${documentSetters} FROM (${d1PublicationRows(documentColumns,chunk)}) incoming WHERE target.entity_type=incoming.entity_type AND target.entity_id=incoming.entity_id`,chunk.count)
  for(const {statement,guard} of d1DropNodes(replaced))items.push(db.prepare(statement),db.prepare(guard))
  const columns=sql.join(D1_RESTORED_NODE.map((name)=>sql.identifier(name)),sql`, `)
  for(const chunk of d1PublicationChunks(restoredNodes))push(sql`INSERT INTO field_value_nodes (${columns}) ${d1PublicationRows(D1_RESTORED_NODE,chunk)}`,chunk.count)
  return Object.freeze(items)
}

export async function prepareReversePublishedFieldsImportD1(db:FieldsImportD1PreparationDb,reversePlan:FieldsPublishedReversePlan,command:FieldsPublishedReverseCommand,registry:FieldTypeRegistry,codeRegistry:CodeFieldsRegistrySnapshot,context:FieldsContext):Promise<D1PreparedContribution<FieldsImportJournal>>{
  const reverseScope=assertD1Scope(reversePlan.scope)
  const scope=assertD1Scope(validateCommand(command,false))
  boundedString(reversePlan.importId,'reversePlan.importId',128)
  if(command.expectedReversePlanId!==reversePlan.reversePlanId||command.expectedPublishedValueCorpusVersion!==reversePlan.publishedValueCorpusVersion)fail('operation-conflict','reverse command identity differs from reverse plan')
  const reverseIdentity={importId:reversePlan.importId,originalPlanId:reversePlan.originalPlanId,manifestHash:reversePlan.manifestHash,publishedValueCorpusVersion:reversePlan.publishedValueCorpusVersion,beforeImageHash:reversePlan.beforeImageHash,counts:reversePlan.counts,scope:reversePlan.scope,requiredAuthority:reversePlan.requiredAuthority,authorizationPolicyVersion:reversePlan.authorizationPolicyVersion,registryVersion:registry.version,codeRegistryVersion:codeRegistry.version,codeRegistryHash:codeRegistry.canonicalHash}
  if(await fieldsRequestHash(reverseIdentity)!==reversePlan.reversePlanId)fail('integrity','reverse plan identity is invalid')
  const authorized=requireAuthorizedFieldsContext(context),scopePolicy=await assertScopeAuthorized(context,scope),requestHash=await fieldsRequestHash({kind:'reverse-published',reversePlanId:reversePlan.reversePlanId,command,registryVersion:registry.version,codeRegistryVersion:codeRegistry.version,codeRegistryHash:codeRegistry.canonicalHash}),principal=principalScope(authorized),receipt=await readFieldsReceipt(db,command.operationId)
  if(receipt){if(receipt.kind!=='fields:import-reverse'||receipt.principalScope!==principal||receipt.requestHash!==requestHash)fail('operation-conflict','operation id was already used with different input or scope');const result=receiptJournal(receipt.result);return boundedD1Contribution(d1Items(await d1ImportReplayGuard(db,command.operationId,'fields:import-reverse',principal,requestHash,reversePlan.importId,result)),result)}
  const current=await readJournal(db,reversePlan.importId);if(!current)fail('access-denied','import session is unavailable');const plan=current.payload.plan
  await assertPlanIdentity(plan);if(!sameScope(scope,plan.scope)||!sameScope(scope,reverseScope)||command.expectedPlanId!==plan.planId||command.expectedManifestHash!==plan.manifestHash||reversePlan.originalPlanId!==plan.planId||reversePlan.manifestHash!==plan.manifestHash)fail('operation-conflict','reverse command identity differs from import plan');if(scopePolicy!==reversePlan.authorizationPolicyVersion)fail('access-denied','import session is unavailable');if(current.journal.state!=='published'||current.journal.nextSection!==null||current.journal.nextOffset!==0)fail('stale-journal','import is not published');const policy=await authorizePlan(context,plan);if(policy!==reversePlan.authorizationPolicyVersion)fail('access-denied','import session is unavailable');await assertRuntimeBindings(db,plan,registry,codeRegistry,false)
  const expectedVersion=commandVersion(command.expectedJournalVersion,'command.expectedJournalVersion');if(expectedVersion===null||command.expectedSection!==null||command.expectedOffset!==0||current.journal.version!==command.expectedJournalVersion)fail('stale-journal','import journal coordinate changed');const published=await readValueCorpus(db,scope);if(current.payload.publishedValueCorpusVersion!==reversePlan.publishedValueCorpusVersion||await hashValueCorpus(published)!==reversePlan.publishedValueCorpusVersion)fail('stale-plan','published corpus changed after reverse planning');const staged=await readVerifiedStaging(db,current.journal,plan);if(await stagingBeforeImageHash(staged)!==reversePlan.beforeImageHash)fail('stale-plan','retained before-image ledger changed');await authorizeReversedDefinitions(db,staged,current.journal.staging.hostSessionId,codeRegistry.optionsPages,context);await assertMayChangeReadOnly(db,plan,staged,registry,context,'undo');const restored=restoredFieldsCorpusSnapshot(published,staged);assertPortableCloneSourcesRetained(published,restored,registry);if(await hashValueCorpus(restored)!==plan.valueCorpusVersion)fail('integrity','published reverse would not restore the original corpus')
  const unusedOutside=db.prepare(mustHold(await assertUnusedOutside(db,staged,scope)))
  const nextVersion=expectedVersion+1,result:FieldsImportJournal=Object.freeze({...current.journal,version:String(nextVersion),state:'reversed',nextSection:null,nextOffset:0}),now=new Date().toISOString(),stagingIdentities=await readVerifiedStagingPrefix(db,current.journal,plan),unchanged=d1Unchanged([...d1CorpusRows(published),d1StagedRows(current.journal,stagingIdentities)]),asBefore=d1Unchanged(d1CorpusRows(restored)),pending=db.prepare(sql`INSERT INTO fields_operation_receipts (operation_id,kind,principal_scope,request_hash,result,created_at) SELECT ${command.operationId},'fields:import-reverse',${principal},${requestHash},${JSON.stringify({pending:true})},${now} WHERE ${unchanged.where}`),pendingGuard=db.prepare(d1AssertPreviousChanges(1)),reversing=db.prepare(sql`UPDATE fields_import_journal SET version=version+1,state='reversing',updated_at=${now} WHERE import_id=${reversePlan.importId} AND host_session_id=${current.journal.staging.hostSessionId} AND version=${expectedVersion} AND state='published' AND next_section IS NULL AND next_offset=0 AND plan_hash=${plan.planId} AND manifest_hash=${plan.manifestHash} AND high_water_mark=${reversePlan.publishedValueCorpusVersion}`),reversingGuard=db.prepare(d1AssertPreviousChanges(1)),mutations=await prepareReversedStagedItems(db,current.journal,staged),restoredGuards=[d1Assertion(asBefore.where),...asBefore.more].map((statement)=>db.prepare(statement)),reversed=db.prepare(sql`UPDATE fields_import_journal SET state='reversed',next_section=NULL,next_offset=0,high_water_mark=${plan.valueCorpusVersion},updated_at=${now} WHERE import_id=${reversePlan.importId} AND version=${nextVersion} AND state='reversing'`),reversedGuard=db.prepare(d1AssertPreviousChanges(1)),complete=db.prepare(sql`UPDATE fields_operation_receipts SET result=${JSON.stringify(result)} WHERE operation_id=${command.operationId} AND kind='fields:import-reverse' AND principal_scope=${principal} AND request_hash=${requestHash} AND json(result)=json(${JSON.stringify({pending:true})})`),completeGuard=db.prepare(d1AssertPreviousChanges(1))
  return boundedD1Contribution(d1Items(unusedOutside,pending,pendingGuard,...unchanged.more.map((statement)=>db.prepare(statement)),reversing,reversingGuard,...mutations,...restoredGuards,reversed,reversedGuard,complete,completeGuard),result)
}

/**
 * Why D1 cannot take this import, with the size or the number of statements, or `undefined`. It goes through all of it without writing anything.
 * An import is published and undone in one batch each. PostgreSQL has no such limits.
 */
export async function tooBigForD1(
  db: FieldsImportD1PreparationDb, plan: FieldsImportPlan, registry: FieldTypeRegistry, codeRegistry: CodeFieldsRegistrySnapshot, context: FieldsContext,
): Promise<string | undefined> {
  const megabytes = (bytes: number) => `${Math.ceil(bytes / 10_000) / 100} MB`
  const tooLong = (what: string, bytes: number) => bytes > D1_ROW_BYTES ? `this import is too big for D1: ${what} takes ${megabytes(bytes)} of ${megabytes(D1_ROW_BYTES)} in one row` : undefined
  const lengthOf = (text: string) => d1ImportEncoder.encode(text).byteLength, planTooLong = tooLong('its plan', lengthOf(storedOnD1(plan).json))
  if (planTooLong) return planTooLong

  const rows = await readValueCorpusRows(db, plan.scope, true), before = canonicalValueCorpus(plan.scope, rows), records = await readRecordsBefore(db, plan.scope)
  // A version of the file is new here, and a definition is read above.
  const nothing: FieldsReader = { execute: async () => [] }, here = new Set(plan.conflicts.filter(({ kind }) => kind === 'exists').map(({ section, sourceKey }) => `${section}:${sourceKey}`))
  const groups: GroupBeforeImages = { groups: new Map(rows.groups.map((row) => [String(row.key), row])), versions: new Map(rows.groupVersions.map((row) => [`${row.groupKey}@${row.revision}`, row])) }
  const blocks = blocksOfImport(db, plan, codeRegistry), staged: { section: FieldsImportSection; ordinal: number; item: StagedItem }[] = []
  for (const section of SECTIONS) {
    for (const [ordinal, source] of sectionItems(plan, section).entries()) {
      const item = await prepareStagedItem(section === 'revisions' && !here.has(`${section}:${source.key}`) ? nothing : db, plan, section, source, groups, records)
      // Blocks are checked when it is their turn. That does not change their size.
      const ready = section === 'entities' || section === 'options' ? await normalizeStagedForPublish(db, plan, item, registry, blocks, context) : item
      const itemTooLong = tooLong(`${section} ${source.key}`, lengthOf(JSON.stringify(ready)))
      if (itemTooLong) return itemTooLong
      staged.push({ section, ordinal, item: ready })
    }
  }

  const journal = { staging: { hostSessionId: crypto.randomUUID(), visibility: 'hiddenUntilPublish' } } as const, counted = { ...nothing, prepare: () => ({}) } as unknown as FieldsImportD1PreparationDb
  const more = (...sets: readonly D1Rows[]) => d1Unchanged(sets).more.length, published = d1CorpusRows(await publishedFieldsCorpus(before, journal, plan, staged))
  const identities = d1StagedRows(journal, staged.map(({ section, ordinal }) => ({ section, ordinal, canonicalHash: plan.planId })))
  const publish = 2 + more(...d1CorpusRows(before), identities, ...d1NodesBefore(staged)) + (await preparePublishedStagedItems(counted, plan, journal, staged, 'nobody')).length
  const undo = 10 + more(...published, identities) + more(...d1CorpusRows(before)) + (await prepareReversedStagedItems(counted, journal, staged)).length
  const statements = Math.max(publish, undo)
  return statements > D1_STATEMENTS ? `this import is too big for D1: ${publish > undo ? 'publishing' : 'undoing'} it takes ${statements} of ${D1_STATEMENTS} statements` : undefined
}

export async function reversePublishedFieldsImport(
  tx:FieldsTransaction,
  reversePlan:FieldsPublishedReversePlan,
  command:FieldsPublishedReverseCommand,
  registry:FieldTypeRegistry,
  codeRegistry:CodeFieldsRegistrySnapshot,
  context:FieldsContext,
  onChange?:OnFieldsImportChange,
):Promise<FieldsImportJournal>{
  assertActiveFieldsTransaction(tx)
  // Saving a value and changing a definition wait here, as they do for each other.
  await inTurn(tx,'definitions')
  boundedString(reversePlan.importId,'reversePlan.importId',128)
  const scope=validateCommand(command,false),authorized=requireAuthorizedFieldsContext(context),scopePolicy=await assertScopeAuthorized(context,scope)
  if(command.expectedReversePlanId!==reversePlan.reversePlanId||command.expectedPublishedValueCorpusVersion!==reversePlan.publishedValueCorpusVersion)fail('operation-conflict','reverse command identity differs from reverse plan')
  const reverseIdentity={importId:reversePlan.importId,originalPlanId:reversePlan.originalPlanId,manifestHash:reversePlan.manifestHash,publishedValueCorpusVersion:reversePlan.publishedValueCorpusVersion,beforeImageHash:reversePlan.beforeImageHash,counts:reversePlan.counts,scope:reversePlan.scope,requiredAuthority:reversePlan.requiredAuthority,authorizationPolicyVersion:reversePlan.authorizationPolicyVersion,registryVersion:registry.version,codeRegistryVersion:codeRegistry.version,codeRegistryHash:codeRegistry.canonicalHash}
  if(await fieldsRequestHash(reverseIdentity)!==reversePlan.reversePlanId)fail('integrity','reverse plan identity is invalid')
  const requestHash=await fieldsRequestHash({kind:'reverse-published',reversePlanId:reversePlan.reversePlanId,command,registryVersion:registry.version,codeRegistryVersion:codeRegistry.version,codeRegistryHash:codeRegistry.canonicalHash})
  const receipt=await readFieldsReceipt(tx,command.operationId)
  if(receipt){assertReceiptReplay(receipt,{kind:'fields:import-reverse',context:authorized,requestHash});return receiptJournal(receipt.result)}

  const current=await readJournal(tx,reversePlan.importId)
  if(!current)fail('access-denied','import session is unavailable')
  const plan=current.payload.plan
  await assertPlanIdentity(plan)
  if(!sameScope(scope,plan.scope)||!sameScope(scope,reversePlan.scope)||command.expectedPlanId!==plan.planId||command.expectedManifestHash!==plan.manifestHash||reversePlan.originalPlanId!==plan.planId||reversePlan.manifestHash!==plan.manifestHash)fail('operation-conflict','reverse command identity differs from import plan')
  if(scopePolicy!==reversePlan.authorizationPolicyVersion)fail('access-denied','import session is unavailable')
  if(current.journal.state!=='published'||current.journal.nextSection!==null||current.journal.nextOffset!==0)fail('stale-journal','import is not published')
  const policy=await authorizePlan(context,plan)
  if(policy!==reversePlan.authorizationPolicyVersion)fail('access-denied','import session is unavailable')
  await assertRuntimeBindings(tx,plan,registry,codeRegistry,false)
  const published = await readValueCorpus(tx, scope)
  if(current.payload.publishedValueCorpusVersion!==reversePlan.publishedValueCorpusVersion||await hashValueCorpus(published)!==reversePlan.publishedValueCorpusVersion)fail('stale-plan','published corpus changed after reverse planning')
  const staged=await readVerifiedStaging(tx,current.journal,plan)
  if(await stagingBeforeImageHash(staged)!==reversePlan.beforeImageHash)fail('stale-plan','retained before-image ledger changed')
  await authorizeReversedDefinitions(tx,staged,current.journal.staging.hostSessionId,codeRegistry.optionsPages,context)
  await assertMayChangeReadOnly(tx,plan,staged,registry,context,'undo')
  assertPortableCloneSourcesRetained(published, restoredFieldsCorpusSnapshot(published, staged), registry)
  await assertUnusedOutside(tx,staged,scope)

  const nextVersion=await casJournal(tx,current,command,{state:'reversed',section:null,offset:0})
  for(const entry of [...staged].reverse())await reverseStagedItem(tx,current.journal.staging.hostSessionId,entry.item)
  const restoredCorpus=await valueCorpusVersion(tx,scope)
  if(restoredCorpus!==plan.valueCorpusVersion)fail('integrity','published reverse did not restore the original corpus')
  const journal:FieldsImportJournal=Object.freeze({...current.journal,version:String(nextVersion),state:'reversed',nextSection:null,nextOffset:0})
  await emitImportEvent(tx,onChange,importEvent('reversed',command.operationId,journal,plan,authorized.actor.userId))
  await writeFieldsReceipt(tx,{operationId:command.operationId,kind:'fields:import-reverse',context:authorized,requestHash,result:journalStorage(journal)})
  return journal
}
