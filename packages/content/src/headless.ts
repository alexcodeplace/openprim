import { canonicalContentMigrationHash } from './canonical-hash.js'
import type { ResolvedContentType } from './registry.js'
import type { ContentSchemaValue } from './schema.js'
import type { ResolvedContentStatus } from './status.js'

const OPERATION_KEYS=[
  'list','count','get','create','update','transition','trash','restore','delete',
  'listRevisions','getRevision','restoreRevision','createAutosave','getAutosave','restoreAutosave',
] as const

export interface ResolvedTaxonomySchema { key:string; version:string; schema:ContentSchemaValue }
export type ContentOperationKey=typeof OPERATION_KEYS[number]
export type ContentOperationErrorCategory='validation'|'authorization'|'notFound'|'conflict'|'capability'|'integrity'
export interface ContentOperationError {code:string;category:ContentOperationErrorCategory;message:string;fieldPath?:string}
export interface ContentHeadlessOperation<K extends ContentOperationKey=ContentOperationKey>{
  typeKey:string;key:K;capability:string;input:ContentSchemaValue;output:ContentSchemaValue;errors:readonly ContentOperationErrorCategory[]
}
export interface ContentHeadlessSchema {
  version:string
  types:readonly ContentSchemaValue[]
  statuses:readonly ContentSchemaValue[]
  taxonomies:readonly ResolvedTaxonomySchema[]
  operations:readonly ContentHeadlessOperation[]
}
export interface ContentFieldsSchemaAdapter { schemaForType(typeKey:string):Promise<ContentSchemaValue> }
export interface ContentSchemaSources {
  types:readonly ResolvedContentType[]
  statuses:readonly ResolvedContentStatus[]
  taxonomies:readonly ResolvedTaxonomySchema[]
  fields?:ContentFieldsSchemaAdapter
}
export type ContentHeadlessErrorCode='invalid-schema-source'
export class ContentHeadlessError extends Error{
  override readonly name='ContentHeadlessError'
  constructor(readonly code:ContentHeadlessErrorCode,readonly detail:string,readonly field?:string){super(`content headless ${code}: ${detail}${field?` (${field})`:''}`)}
}

const ERRORS=Object.freeze(['validation','authorization','notFound','conflict','capability','integrity'] as const)
function schemaValue(value:unknown,path='schema'):ContentSchemaValue{
  if(value===null||typeof value==='string'||typeof value==='boolean')return value
  if(typeof value==='number'){if(!Number.isFinite(value))throw new ContentHeadlessError('invalid-schema-source','contains a non-finite number',path);return value}
  if(value instanceof Date)return value.toISOString()
  if(Array.isArray(value))return Object.freeze(value.map((item,index)=>schemaValue(item,`${path}.${index}`)))
  if(typeof value==='object'){
    const out:Record<string,ContentSchemaValue>={}
    for(const key of Object.keys(value as object).sort()){
      const child=(value as Record<string,unknown>)[key]
      if(child!==undefined)out[key]=schemaValue(child,`${path}.${key}`)
    }
    return Object.freeze(out)
  }
  throw new ContentHeadlessError('invalid-schema-source','contains a non-serializable value',path)
}
function uniqueByKey<T extends {key:string}>(values:readonly T[],field:string):Map<string,T>{const map=new Map<string,T>();for(const value of values){if(!value||typeof value.key!=='string'||!value.key)throw new ContentHeadlessError('invalid-schema-source','contains an invalid key',field);if(map.has(value.key))throw new ContentHeadlessError('invalid-schema-source',`duplicate key ${value.key}`,field);map.set(value.key,value)}return map}

function jsonSchema(type:string,properties?:Record<string,ContentSchemaValue>,required:readonly string[]=[]):ContentSchemaValue{return Object.freeze({type,...(properties?{properties:Object.freeze(properties)}:{}),...(required.length?{required:Object.freeze([...required])}:{})})}
const STRING=jsonSchema('string'),NUMBER=jsonSchema('number'),BOOLEAN=jsonSchema('boolean'),DATE=Object.freeze({type:'string',format:'date-time'}),UUID=Object.freeze({type:'string',format:'uuid'}),ENTRY=Object.freeze({$ref:'ContentEntry'}),REVISION=Object.freeze({$ref:'ContentRevision'}),AUTOSAVE=Object.freeze({$ref:'ContentAutosave'})
function operationSchemas(key:ContentOperationKey):{input:ContentSchemaValue;output:ContentSchemaValue}{
  switch(key){
    case 'list':return {input:Object.freeze({$ref:'ContentListQuery'}),output:Object.freeze({$ref:'ContentPage'})}
    case 'count':return {input:Object.freeze({$ref:'ContentListQuery'}),output:NUMBER}
    case 'get':return {input:jsonSchema('object',{id:UUID,passwordProof:STRING},['id']),output:Object.freeze({$ref:'ProtectedContentRead'})}
    case 'create':return {input:Object.freeze({$ref:'ContentWriteInputWithOperationId'}),output:ENTRY}
    case 'update':return {input:jsonSchema('object',{id:UUID,patch:Object.freeze({$ref:'ContentUpdatePatch'}),expectedUpdatedAt:DATE,operationId:STRING},['id','patch','expectedUpdatedAt','operationId']),output:ENTRY}
    case 'transition':return {input:jsonSchema('object',{id:UUID,to:STRING,scheduleAt:DATE,publishedAt:DATE,expectedUpdatedAt:DATE,operationId:STRING},['id','to','expectedUpdatedAt','operationId']),output:ENTRY}
    case 'trash':case 'restore':return {input:jsonSchema('object',{id:UUID,expectedUpdatedAt:DATE,operationId:STRING},['id','expectedUpdatedAt','operationId']),output:ENTRY}
    case 'delete':return {input:jsonSchema('object',{id:UUID,expectedUpdatedAt:DATE,operationId:STRING},['id','expectedUpdatedAt','operationId']),output:Object.freeze({$ref:'EntityRef'})}
    case 'listRevisions':return {input:jsonSchema('object',{id:UUID,before:NUMBER,limit:NUMBER},['id']),output:Object.freeze({$ref:'ContentRevisionPage'})}
    case 'getRevision':return {input:jsonSchema('object',{id:UUID,revisionId:UUID},['id','revisionId']),output:REVISION}
    case 'restoreRevision':return {input:jsonSchema('object',{id:UUID,revisionId:UUID,expectedUpdatedAt:DATE,operationId:STRING},['id','revisionId','expectedUpdatedAt','operationId']),output:ENTRY}
    case 'createAutosave':return {input:jsonSchema('object',{id:UUID,snapshot:Object.freeze({$ref:'ContentUpdatePatch'}),parentRevisionId:UUID,operationId:STRING},['id','snapshot','parentRevisionId','operationId']),output:AUTOSAVE}
    case 'getAutosave':return {input:jsonSchema('object',{id:UUID,autosaveId:UUID},['id','autosaveId']),output:AUTOSAVE}
    case 'restoreAutosave':return {input:jsonSchema('object',{id:UUID,autosaveId:UUID,expectedUpdatedAt:DATE,operationId:STRING},['id','autosaveId','expectedUpdatedAt','operationId']),output:ENTRY}
  }
}
function enabledKeys(type:ResolvedContentType):readonly ContentOperationKey[]{
  if(type.rest===false)return []
  const keys:ContentOperationKey[]=['list','count','get',...(type.active?['create' as const]:[]),'update','transition','trash','restore','delete']
  if(type.rest.revisions&&type.supports.includes('revisions'))keys.push('listRevisions','getRevision','restoreRevision')
  if(type.rest.autosaves&&type.rest.revisions&&type.supports.includes('revisions'))keys.push('createAutosave','getAutosave','restoreAutosave')
  return keys
}
function capabilityLabel(type:ResolvedContentType,key:ContentOperationKey):string{
  switch(key){
    case 'list':case 'count':case 'get':return type.capabilities.read
    case 'create':return type.capabilities.create
    case 'delete':return `${type.capabilities.deleteOwn}|${type.capabilities.deleteOthers}`
    case 'transition':return `${type.capabilities.editOwn}|${type.capabilities.editOthers};published:${type.capabilities.publish}`
    default:return `${type.capabilities.editOwn}|${type.capabilities.editOthers}`
  }
}
function typeSchema(type:ResolvedContentType,fields?:ContentSchemaValue):ContentSchemaValue{return schemaValue({
  key:type.key,version:type.version,revision:type.revision,canonicalHash:type.canonicalHash,active:type.active,labels:type.labels,description:type.description,
  public:type.public,hierarchical:type.hierarchical,excludeFromSearch:type.excludeFromSearch,publiclyQueryable:type.publiclyQueryable,
  supports:type.supports,taxonomies:type.taxonomies,capabilities:type.capabilities,rest:type.rest,statusKeys:type.statusKeys,
  defaultTemplateKey:type.defaultTemplateKey,template:type.template,templateLock:type.templateLock,...(fields===undefined?{}:{fields}),
})}
function statusSchema(status:ResolvedContentStatus):ContentSchemaValue{return schemaValue({key:status.key,version:status.version,revision:status.revision,canonicalHash:status.canonicalHash,active:status.active,label:status.label,published:status.published,internal:status.internal,excludeFromSearch:status.excludeFromSearch,publiclyQueryable:status.publiclyQueryable,showInAdminAll:status.showInAdminAll,showInAdminStatusFilter:status.showInAdminStatusFilter,dateLabel:status.dateLabel,transitionInput:status.transitionInput})}

export async function generateContentSchema(sources:ContentSchemaSources):Promise<ContentHeadlessSchema>{
  const types=uniqueByKey(sources.types,'types'),statuses=uniqueByKey(sources.statuses,'statuses'),taxonomies=uniqueByKey(sources.taxonomies,'taxonomies')
  for(const taxonomy of taxonomies.values())if(typeof taxonomy.version!=='string'||!taxonomy.version)throw new ContentHeadlessError('invalid-schema-source',`taxonomy ${taxonomy.key} has no version`,'taxonomies')
  const serializedTypes:ContentSchemaValue[]=[]
  const operations:ContentHeadlessOperation[]=[]
  for(const type of [...types.values()].sort((a,b)=>a.key.localeCompare(b.key))){
    if(type.rest!==false){
      for(const statusKey of type.statusKeys??[])if(!statuses.has(statusKey))throw new ContentHeadlessError('invalid-schema-source',`type ${type.key} references missing status ${statusKey}`,'types')
      for(const taxonomyKey of type.taxonomies)if(!taxonomies.has(taxonomyKey))throw new ContentHeadlessError('invalid-schema-source',`type ${type.key} references missing taxonomy schema ${taxonomyKey}`,'taxonomies')
      if(type.supports.includes('customFields')&&!sources.fields)throw new ContentHeadlessError('invalid-schema-source',`type ${type.key} exposes custom fields without a fields schema adapter`,'fields')
    }
    let fields:ContentSchemaValue|undefined
    if(sources.fields&&type.rest!==false)fields=schemaValue(await sources.fields.schemaForType(type.key),`fields.${type.key}`)
    serializedTypes.push(typeSchema(type,fields))
    for(const key of enabledKeys(type)){
      const schemas=operationSchemas(key)
      operations.push(Object.freeze({typeKey:type.key,key,capability:capabilityLabel(type,key),input:schemas.input,output:schemas.output,errors:ERRORS}))
    }
  }
  const serializedStatuses=[...statuses.values()].sort((a,b)=>a.key.localeCompare(b.key)).map(statusSchema)
  const serializedTaxonomies=[...taxonomies.values()].sort((a,b)=>a.key.localeCompare(b.key)).map((taxonomy)=>Object.freeze({key:taxonomy.key,version:taxonomy.version,schema:schemaValue(taxonomy.schema,`taxonomies.${taxonomy.key}`)}))
  const hashInput=schemaValue({types:serializedTypes,statuses:serializedStatuses,taxonomies:serializedTaxonomies,operations})
  const version=await canonicalContentMigrationHash(hashInput)
  return Object.freeze({version,types:Object.freeze(serializedTypes),statuses:Object.freeze(serializedStatuses),taxonomies:Object.freeze(serializedTaxonomies),operations:Object.freeze(operations)})
}
