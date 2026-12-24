import { sql, type SQLWrapper } from 'drizzle-orm'
import { assertOldFieldsMoved } from './migrations/old-tables.js'
import type { EntityRef } from './model.js'
import { parseTransferRevisionSourceVersion } from './transfer-revision.js'
import {
  FIELD_DEFINITION_LIMITS,
  createFieldTypeRegistry,
  requireAuthorizedFieldsContext,
  type FieldTypeRegistry,
  type FieldsContext,
  type ResolvedAnyFieldDefinition,
} from './types.js'
import {
  canonicalFieldGroupHash,
  parseFieldGroupDefinition,
  type AnyFieldDefinition,
  type FieldGroup,
  type FieldPath,
  type FieldStorageValue,
  type FieldValueNodeRow,
} from './schema.js'
import { decodeFieldValueNodes, redactFieldValueForRevision } from './values.js'
import {
  FieldsLifecycleError, assertDefinitionMigration, assertFieldsAuthorized, assertCapability, fieldsRequestHash,
  type FieldsBackupPayload, type FieldsBackupRevisionSnapshot, type GroupCorpus,
} from './definition-lifecycle.js'
import { __optionsLifecycleInternals, type FieldsReader, type OptionsPageDefinition } from './options.js'
import { __fieldBlockLifecycleInternals, createReusableBlockResolver, parseBlockDocument, resolveFieldBlocks,
  validateBlockDocument, STORED_BLOCK_POLICY, type CodeFieldBlock, type FieldBlockDefinition } from './blocks.js'
import { resolveFieldDefinitionVersion } from './definitions.js'
import { FieldsImportError, type FieldsExportManifest, type FieldsRevisionExport, type FieldDefinitionVersionExport, type FieldBlockDefinitionVersionExport } from './import.js'
import { cloneSourceKey, createPortableCloneProjector, portableClonePins, type CloneSourcePin } from './portable-clones.js'

export interface FieldsExportSelection {
  readonly groups?: readonly string[]
  readonly entities?: readonly EntityRef[]
  readonly includeRevisions?: boolean
  readonly includeOptions?: boolean
  readonly includeBlocks?: boolean
}

interface NodeRow extends Record<string, unknown> {
  nodeId:string; entityType:string; entityId:string; groupKey:string; definitionRevision:number|string; fieldKey:string; path:string
  parentNodeId:string|null; rowId:string|null; layoutKey:string|null; nodeKind:FieldValueNodeRow['nodeKind']; ordinal:number|string
  isNull:boolean|number; valueText:string|null; valueNumber:number|string|null; valueBoolean:boolean|number|null; valueDateTime:string|null; valueRef:string|null; valueJson:string|null
}
interface GroupVersionRow extends Record<string,unknown>{groupKey:string;revision:number|string;canonicalHash:string;definition:unknown;createdAt:Date|string;origin:'code'|'db'|'import'}
interface GroupCurrentRow extends Record<string,unknown>{key:string;definition:unknown;currentRevision:number|string}
interface RevisionRow extends Record<string,unknown>{id:string;entityType:string;entityId:string;parentRevisionId:string;parentAutosaveId:string|null;kind:string;retentionClass:string|null;definitionVersions:unknown;values:unknown;blockDocument:unknown|null;createdAt:Date|string;createdBy:string;sourceVersion:string|number}
interface OptionCurrentRow extends Record<string,unknown>{key:string;definition:unknown}
interface BlockCurrentRow extends Record<string,unknown>{key:string;definition:unknown}
interface BlockVersionRow extends Record<string,unknown>{blockKey:string;revision:number|string;canonicalHash:string;definition:unknown;createdAt:Date|string;origin:'code'|'db'|'import'}
interface BlockDocumentRow extends Record<string,unknown>{entityType:string;entityId:string;version:number|string;document:unknown;definitionVersions:unknown}

function rowsOf<Row extends Record<string,unknown>>(value:unknown):readonly Row[]{if(Array.isArray(value))return value as Row[];if(typeof value==='object'&&value!==null&&Array.isArray((value as {rows?:unknown}).rows))return (value as {rows:Row[]}).rows;throw new Error('database adapter returned invalid rows')}
async function execute<Row extends Record<string,unknown>>(db:FieldsReader,query:SQLWrapper):Promise<readonly Row[]>{return rowsOf<Row>(await db.execute(query))}
function parseJson(value:unknown,field:string):unknown{if(typeof value!=='string')return value;try{return JSON.parse(value) as unknown}catch{throw new Error(`${field} contains invalid JSON`)}}
function record(value:unknown,field:string):Record<string,unknown>{const parsed=parseJson(value,field);if(typeof parsed!=='object'||parsed===null||Array.isArray(parsed))throw new Error(`${field} is malformed`);return parsed as Record<string,unknown>}
function positive(value:unknown,field:string):number{const n=Number(value);if(!Number.isSafeInteger(n)||n<1)throw new Error(`${field} is invalid`);return n}
function iso(value:unknown,field:string):string{const date=value instanceof Date?new Date(value):new Date(String(value));if(Number.isNaN(date.getTime()))throw new Error(`${field} is invalid`);return date.toISOString()}
function normalizedGroupKey(value:string):string{if(!/^[a-z][a-z0-9_]*$/.test(value))throw new Error('selection contains invalid group key');return value}
function normalizedRef(value:EntityRef):EntityRef{if(!value.entityType||!value.entityId||value.entityType.length>256||value.entityId.length>512)throw new Error('selection contains invalid entity reference');return Object.freeze({entityType:value.entityType,entityId:value.entityId})}
function node(row:NodeRow):FieldValueNodeRow{return Object.freeze({nodeId:String(row.nodeId),entityType:String(row.entityType),entityId:String(row.entityId),groupKey:String(row.groupKey),definitionRevision:Number(row.definitionRevision),fieldKey:String(row.fieldKey),path:String(row.path),parentNodeId:row.parentNodeId===null?null:String(row.parentNodeId),rowId:row.rowId===null?null:String(row.rowId),layoutKey:row.layoutKey===null?null:String(row.layoutKey),nodeKind:row.nodeKind,ordinal:Number(row.ordinal),isNull:row.isNull===true||row.isNull===1,valueText:row.valueText,valueNumber:row.valueNumber===null?null:Number(row.valueNumber),valueBoolean:row.valueBoolean===null?null:row.valueBoolean===true||row.valueBoolean===1,valueDateTime:row.valueDateTime,valueRef:row.valueRef,valueJson:row.valueJson})}

function plain(value:unknown,field:string):Record<string,unknown>{if(typeof value!=='object'||value===null||Array.isArray(value)||Object.getPrototypeOf(value)!==Object.prototype)throw new Error(`${field} must be a plain object`);return value as Record<string,unknown>}
function sanitizeCustom(value:unknown,registry:FieldTypeRegistry):unknown{
  const row=plain(value,'field'),type=String(row.type),copy:Record<string,unknown>={...row}
  if(!registry.has(type))throw new Error(`unregistered field type ${type}`)
  if(type==='group'||type==='repeater'){const settings=plain(row.settings,'field.settings');copy.settings={...settings,fields:(settings.fields as unknown[]).map((child)=>sanitizeCustom(child,registry))}}
  if(type==='flexible'){const settings=plain(row.settings,'field.settings');copy.settings={...settings,layouts:(settings.layouts as unknown[]).map((layoutRaw)=>{const layout=plain(layoutRaw,'layout');return {...layout,fields:(layout.fields as unknown[]).map((child)=>sanitizeCustom(child,registry))}})}}
  if(!registry.builtInTypes.has(type as never))return {...copy,type:'text',settings:{}}
  return copy
}
function validateFieldTree(value:unknown,registry:FieldTypeRegistry):ResolvedAnyFieldDefinition{
  const raw=plain(value,'field'),type=String(raw.type),descriptor=registry.resolve(type);if(!descriptor)throw new Error(`unregistered field type ${type}`)
  const parsed=descriptor.parseDefinition(registry.builtInTypes.has(type as never)?sanitizeCustom(raw,registry):raw,FIELD_DEFINITION_LIMITS);if(parsed.type!==type)throw new Error('field descriptor changed type identity')
  if(type==='group'||type==='repeater'){const settings=plain(raw.settings,'field.settings');for(const child of settings.fields as unknown[])validateFieldTree(child,registry)}
  if(type==='flexible'){const settings=plain(raw.settings,'field.settings');for(const layoutRaw of settings.layouts as unknown[]){const layout=plain(layoutRaw,'layout');for(const child of layout.fields as unknown[])validateFieldTree(child,registry)}}
  return parsed
}
function parseGroup(value:unknown,registry:FieldTypeRegistry):FieldGroup{
  const raw=plain(parseJson(value,'field group'),'field group'),fields=raw.fields;if(!Array.isArray(fields))throw new Error('field group fields are malformed');for(const field of fields)validateFieldTree(field,registry)
  const structural=parseFieldGroupDefinition({...raw,fields:fields.map((field)=>sanitizeCustom(field,registry))})
  return Object.freeze({...structural,fields:Object.freeze(fields.map((field)=>Object.freeze({...plain(field,'field')})))}) as unknown as FieldGroup
}
function definitionVersions(value:unknown):Readonly<Record<string,number>>{const source=record(value,'definitionVersions'),out:Record<string,number>={};for(const [key,raw] of Object.entries(source))out[key]=positive(raw,`definitionVersions.${key}`);return Object.freeze(out)}

function redactedGroupValues(group:FieldGroup,input:Readonly<Record<string,unknown>>,registry:FieldTypeRegistry,sourceRef:EntityRef,base:FieldPath,omissions:{sourceRef:EntityRef;fieldPath:FieldPath;reason:'sensitive'|'unauthorized'}[]):Readonly<Record<string,unknown>>{
  const output:Record<string,unknown>={}
  const walk=(fields:readonly AnyFieldDefinition[],source:Readonly<Record<string,unknown>>,target:Record<string,unknown>,path:FieldPath):void=>{
    for(const field of fields){if(!Object.prototype.hasOwnProperty.call(source,field.key))continue;const value=source[field.key],fieldPath=Object.freeze([...path,field.key]) as FieldPath
      if(field.type==='password'){omissions.push(Object.freeze({sourceRef,fieldPath,reason:'sensitive'}));continue}
      if(field.type==='group'&&value&&typeof value==='object'&&!Array.isArray(value)){const child:Record<string,unknown>={};walk((field.settings as {fields:readonly AnyFieldDefinition[]}).fields,value as Record<string,unknown>,child,fieldPath);target[field.key]=Object.freeze(child);continue}
      if(field.type==='repeater'&&Array.isArray(value)){target[field.key]=Object.freeze(value.map((raw,index)=>{const row=plain(raw,`repeater.${index}`),values=plain(row.values,`repeater.${index}.values`),child:Record<string,unknown>={};walk((field.settings as {fields:readonly AnyFieldDefinition[]}).fields,values,child,Object.freeze([...fieldPath,index]) as FieldPath);return Object.freeze({...row,values:Object.freeze(child)})}));continue}
      if(field.type==='flexible'&&Array.isArray(value)){target[field.key]=Object.freeze(value.map((raw,index)=>{const row=plain(raw,`flexible.${index}`),layout=(field.settings as {layouts:readonly {key:string;fields:readonly AnyFieldDefinition[]}[]}).layouts.find((item)=>item.key===row.layoutKey);if(!layout)return row;const values=plain(row.values,`flexible.${index}.values`),child:Record<string,unknown>={};walk(layout.fields,values,child,Object.freeze([...fieldPath,index]) as FieldPath);return Object.freeze({...row,values:Object.freeze(child)})}));continue}
      if(field.type==='clone'){omissions.push(Object.freeze({sourceRef,fieldPath,reason:'sensitive'}));continue}
      const descriptor=registry.resolve(field.type);if(!descriptor)throw new Error(`unregistered field type ${field.type}`);const redacted=redactFieldValueForRevision(field as never,value,registry);if(redacted==='omit'){omissions.push(Object.freeze({sourceRef,fieldPath,reason:'sensitive'}));continue}target[field.key]=redacted
    }
  }
  walk(group.fields,input,output,base)
  return Object.freeze(output)
}
type ExportOmission = FieldsExportManifest['omissions'][number]
type ResolveGroupVersion = (key: string, revision: number) => Promise<FieldGroup>

const groupVersionColumns = sql`group_key AS "groupKey",revision,canonical_hash AS "canonicalHash",
  definition,created_at AS "createdAt",origin`
const visibleGroupVersions = sql`(host_session_id IS NULL OR EXISTS (
  SELECT 1 FROM fields_import_journal j WHERE j.host_session_id = field_definition_versions.host_session_id AND j.state = 'published'
))`

function exportedVersion(row: GroupVersionRow, registry: FieldTypeRegistry): FieldDefinitionVersionExport {
  return Object.freeze({ groupKey: row.groupKey, revision: positive(row.revision, 'revision'), canonicalHash: String(row.canonicalHash),
    definition: parseGroup(row.definition, registry), createdAt: iso(row.createdAt, 'createdAt'), origin: row.origin })
}

async function collectPortableCloneVersions(db: FieldsReader, versions: FieldDefinitionVersionExport[], registry: FieldTypeRegistry,
  context: FieldsContext, d1: boolean): Promise<void> {
  const known = new Map(versions.map(version => [cloneSourceKey(version), version]))
  const checked = new Set<string>()
  let pending: readonly FieldDefinitionVersionExport[] = [...versions]
  for (let depth = 0; pending.length; depth++) {
    const missing = new Map<string, CloneSourcePin>()
    for (const version of pending) {
      for (const pin of portableClonePins(version.definition)) {
        const key = cloneSourceKey(pin)
        if (checked.has(key)) continue
        await assertFieldsAuthorized(context, 'manageDefinitions', { entityType: 'fields-group-definition', entityId: pin.groupKey })
        const source = known.get(key)
        if (source) {
          if (await canonicalFieldGroupHash(source.definition) !== pin.canonicalHash) {
            throw new FieldsImportError('integrity', 'pinned clone source definition is corrupt')
          }
          checked.add(key)
        } else missing.set(key, pin)
      }
    }
    if (!missing.size) break
    if (depth >= 12 || checked.size + missing.size > 1_000) {
      throw new FieldsImportError('limit', 'pinned clone sources exceed export limits')
    }
    const pairs = [...missing.values()].map(({ groupKey, canonicalHash }) => [groupKey, canonicalHash])
    const wanted = d1 ? sql`SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(${d1KeySet(pairs)})`
      : sql`VALUES ${sql.join(pairs.map(([key, hash]) => sql`(${key}, ${hash})`), sql`, `)}`
    const rows = await execute<GroupVersionRow>(db, sql`SELECT ${groupVersionColumns} FROM field_definition_versions
      WHERE (group_key, canonical_hash) IN (${wanted}) AND ${visibleGroupVersions} ORDER BY group_key, revision`)
    const found = new Map<string, FieldDefinitionVersionExport>()
    for (const row of rows) {
      const version = exportedVersion(row, registry), key = cloneSourceKey(version)
      if (!missing.has(key) || found.has(key)) continue
      if (await canonicalFieldGroupHash(version.definition) !== version.canonicalHash) {
        throw new FieldsImportError('integrity', 'pinned clone source definition is corrupt')
      }
      found.set(key, version)
    }
    if (found.size !== missing.size) throw new FieldsImportError('integrity', 'pinned clone source definition is unavailable')
    pending = [...found.values()]
    versions.push(...pending)
    for (const [key, version] of found) { known.set(key, version); checked.add(key) }
  }
}

function refKey(ref: EntityRef): string {
  return JSON.stringify([ref.entityType, ref.entityId])
}

function oneRef(ref: EntityRef): SQLWrapper {
  return sql`entity_type = ${ref.entityType} AND entity_id = ${ref.entityId}`
}

function d1KeySet(values: readonly unknown[]): string {
  const bound = JSON.stringify(values)
  if (new TextEncoder().encode(bound).byteLength > 1_000_000) {
    throw new FieldsImportError('limit', 'fields export exceeds the D1 bound-value budget', 'd1BoundValueBytes')
  }
  return bound
}

function refSet(refs: readonly EntityRef[]): SQLWrapper {
  const pairs = d1KeySet(refs.map(({ entityType, entityId }) => [entityType, entityId]))
  return sql`(entity_type, entity_id) IN (
    SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(${pairs})
  )`
}

function groupRowsByEntity<Row extends EntityRef>(rows: readonly Row[]): ReadonlyMap<string, readonly Row[]> {
  const grouped = new Map<string, Row[]>()
  for (const row of rows) {
    const key = refKey(row)
    const current = grouped.get(key)
    if (current) current.push(row)
    else grouped.set(key, [row])
  }
  return grouped
}

async function readNodes(db: FieldsReader, scope: SQLWrapper, limit?: number): Promise<readonly NodeRow[]> {
  return execute<NodeRow>(db, sql`SELECT node_id AS "nodeId",entity_type AS "entityType",entity_id AS "entityId",
    group_key AS "groupKey",definition_revision AS "definitionRevision",field_key AS "fieldKey",path,
    parent_node_id AS "parentNodeId",row_id AS "rowId",layout_key AS "layoutKey",node_kind AS "nodeKind",
    ordinal,is_null AS "isNull",value_text AS "valueText",value_number AS "valueNumber",value_boolean AS "valueBoolean",
    value_date_time AS "valueDateTime",value_ref AS "valueRef",value_json AS "valueJson"
    FROM field_value_nodes WHERE ${scope} AND (host_session_id IS NULL OR EXISTS (
      SELECT 1 FROM fields_import_journal j WHERE j.host_session_id = field_value_nodes.host_session_id AND j.state = 'published'
    )) ORDER BY entity_type,entity_id,group_key,path ${limit === undefined ? sql.empty() : sql`LIMIT ${limit}`}`)
}

async function readRevisions(db: FieldsReader, scope: SQLWrapper, backupLimit?: number): Promise<readonly RevisionRow[]> {
  const backup = backupLimit === undefined ? sql.empty() : sql`, parent_autosave_id AS "parentAutosaveId", kind, retention_class AS "retentionClass"`
  const revisionOnly = backupLimit === undefined ? sql`AND kind = 'revision'` : sql.empty()
  return execute<RevisionRow>(db, sql`SELECT id,entity_type AS "entityType",entity_id AS "entityId",
    parent_revision_id AS "parentRevisionId",definition_versions AS "definitionVersions","values" AS "values",
    block_document AS "blockDocument",created_at AS "createdAt",created_by AS "createdBy",source_version AS "sourceVersion" ${backup}
    FROM field_revisions WHERE ${scope} ${revisionOnly} AND (host_session_id IS NULL OR EXISTS (
      SELECT 1 FROM fields_import_journal j WHERE j.host_session_id = field_revisions.host_session_id AND j.state = 'published'
    )) ORDER BY entity_type,entity_id,created_at,id ${backupLimit === undefined ? sql.empty() : sql`LIMIT ${backupLimit}`}`)
}

async function readDocuments(db: FieldsReader, scope: SQLWrapper): Promise<readonly BlockDocumentRow[]> {
  return execute<BlockDocumentRow>(db, sql`SELECT entity_type AS "entityType",entity_id AS "entityId",version,document,
    definition_versions AS "definitionVersions" FROM field_block_documents WHERE ${scope}
    AND (host_session_id IS NULL OR EXISTS (
      SELECT 1 FROM fields_import_journal j WHERE j.host_session_id = field_block_documents.host_session_id AND j.state = 'published'
    )) ORDER BY entity_type,entity_id`)
}

export async function exportEntityValues(
  rows: readonly NodeRow[],
  ref: EntityRef,
  registry: FieldTypeRegistry,
  resolve: ResolveGroupVersion,
  omissions: ExportOmission[],
  cloneResolver?: FieldsContext['cloneResolver'],
) {
  const buckets = new Map<string, NodeRow[]>()
  for (const row of rows) {
    const bucket = buckets.get(row.groupKey) ?? []
    bucket.push(row)
    buckets.set(row.groupKey, bucket)
  }
  const values: Record<string, Readonly<Record<string, unknown>>> = {}
  const definitionVersions: Record<string, number> = {}
  for (const [key, bucket] of [...buckets].sort(([a], [b]) => a.localeCompare(b))) {
    const revisions = new Set(bucket.map((row) => positive(row.definitionRevision, 'node definition revision')))
    if (revisions.size !== 1) throw new Error(`entity group mixes immutable revisions: ${key}`)
    const revision = revisions.values().next().value!
    const definition = await resolve(key, revision)
    const decoded = decodeFieldValueNodes(definition, bucket.map(node), { definitionRevision: revision, ...(cloneResolver ? { cloneResolver } : {}) })
    values[key] = redactedGroupValues(definition, decoded, registry, ref, Object.freeze([key]) as FieldPath, omissions)
    definitionVersions[key] = revision
  }
  return { values: Object.freeze(values), definitionVersions: Object.freeze(definitionVersions) }
}

async function readRevisionValues(
  row: RevisionRow, ref: EntityRef, registry: FieldTypeRegistry, resolve: ResolveGroupVersion, omissions: ExportOmission[],
  allowPrefixedPins = false,
) {
  const pinned = definitionVersions(row.definitionVersions)
  const source = record(row.values, 'revision values')
  const values: Record<string, Readonly<Record<string, unknown>>> = {}
  for (const [key, value] of Object.entries(source)) {
    const revision = pinned[key] ?? (allowPrefixedPins ? pinned[`group:${key}`] : undefined)
    if (!revision) continue
    const group = await resolve(key, revision)
    values[key] = redactedGroupValues(group, record(value, `revision.${key}`), registry, ref, Object.freeze([key]) as FieldPath, omissions)
  }
  const block = row.blockDocument === null ? undefined
    : parseBlockDocument(JSON.stringify(parseJson(row.blockDocument, 'revision block')), STORED_BLOCK_POLICY)
  return { pinned, source, values: Object.freeze(values), block }
}

function backupText(value: unknown, field: string, max = 512): string {
  if (typeof value !== 'string' || value.length < 1 || value.length > max) {
    throw new FieldsLifecycleError('backup-invalid', 'fields backup metadata is malformed', field)
  }
  return value
}

export async function projectFieldGroupBackup(db: FieldsReader, group: FieldGroup, revision: number, corpus: GroupCorpus,
  context: FieldsContext, codeBlocks?: readonly CodeFieldBlock[]): Promise<FieldsBackupPayload> {
  const { key } = group
  if (corpus.nodes.length + corpus.revisions.length + corpus.documents.length > 20_000) {
    throw new FieldsLifecycleError('too-large', 'field group backup exceeds the row limit')
  }
  const refs = new Map<string, EntityRef>()
  for (const row of [...corpus.nodes, ...corpus.revisions]) {
    const ref = normalizedRef(row)
    refs.set(refKey(ref), ref)
  }
  for (const row of corpus.documents) {
    const ref = normalizedRef({ entityType: row.entityType, entityId: row.entityId ?? row.identity })
    refs.set(refKey(ref), ref)
  }
  for (const ref of refs.values()) await assertFieldsAuthorized(context, 'read', ref)
  const registry = context.fieldTypeRegistry ?? createFieldTypeRegistry()
  const known = new Map<string, FieldGroup>()
  const resolve: ResolveGroupVersion = async (groupKey, pin) => {
    const identity = JSON.stringify([groupKey, pin])
    const existing = known.get(identity)
    if (existing) return existing
    const pinned = await resolveFieldDefinitionVersion(db, groupKey, pin)
    known.set(identity, pinned.definition)
    return pinned.definition
  }
  if (await fieldsRequestHash(await resolve(key, revision)) !== await fieldsRequestHash(group)) {
    throw new FieldsLifecycleError('backup-invalid', 'field group backup definition is unavailable')
  }
  const omitted: ExportOmission[] = []
  const values: NonNullable<FieldsBackupPayload['values']>[number][] = []
  for (const bucket of groupRowsByEntity(corpus.nodes).values()) {
    const ref = normalizedRef(bucket[0]!)
    const node = await exportEntityValues(bucket, ref, registry, resolve, omitted)
    values.push(Object.freeze({ ref, groupKey: key, definitionRevision: node.definitionVersions[key]!, values: node.values[key] as FieldStorageValue }))
  }
  const data = await projectBackupDocuments(db, corpus.revisions, corpus.documents, context, registry, resolve, omitted, false, codeBlocks)
  return Object.freeze({ version: 1, groupDefinitions: Object.freeze([Object.freeze({ key, definition: group, revision })]),
    values: Object.freeze(values), ...data })
}

type BackupDocumentRow = Record<string, unknown> & { section: 'current' | 'reusable'; identity: string; entityType: string }

export async function projectBlockBackupData(db: FieldsReader, revisions: readonly Record<string, unknown>[],
  documents: readonly BackupDocumentRow[], context: FieldsContext, codeBlocks?: readonly CodeFieldBlock[]): Promise<Pick<FieldsBackupPayload, 'blockDocuments' | 'reusableBlocks' | 'revisions'>> {
  const refs = new Map<string, EntityRef>()
  for (const row of [...revisions, ...documents.map(row => ({ ...row, entityId: row.entityId ?? row.identity }))]) {
    const ref = normalizedRef({ entityType: backupText(row.entityType, 'entityType'), entityId: backupText(row.entityId, 'entityId') })
    refs.set(refKey(ref), ref)
  }
  for (const ref of refs.values()) await assertFieldsAuthorized(context, 'read', ref)
  const registry = context.fieldTypeRegistry ?? createFieldTypeRegistry()
  const pins = new Map<string, FieldGroup>()
  const resolve: ResolveGroupVersion = async (key, revision) => {
    const identity = JSON.stringify([key, revision])
    const existing = pins.get(identity)
    if (existing) return existing
    const { definition } = await resolveFieldDefinitionVersion(db, key, revision)
    pins.set(identity, definition)
    return definition
  }
  return projectBackupDocuments(db, revisions, documents, context, registry, resolve, [], true, codeBlocks)
}

async function projectBackupDocuments(db: FieldsReader, historyRows: readonly Record<string, unknown>[],
  documentRows: readonly BackupDocumentRow[], context: FieldsContext, registry: FieldTypeRegistry,
  resolve: ResolveGroupVersion, omitted: ExportOmission[], preserveMetadata = false, codeBlocks?: readonly CodeFieldBlock[]) {
  const revisions: FieldsBackupRevisionSnapshot[] = []
  const blockRegistry = documentRows.length > 0 || historyRows.some(row => row.blockDocument !== null) ? await resolveFieldBlocks(db, { codeBlocks }) : undefined
  const reusableResolver = createReusableBlockResolver(db)
  async function validatedDocument(value: unknown) {
    const document = parseBlockDocument(JSON.stringify(parseJson(value, 'backup document')), STORED_BLOCK_POLICY)
    await validateBlockDocument(document, blockRegistry!, reusableResolver, context,
      preserveMetadata ? { ...STORED_BLOCK_POLICY, allowUnknownPreserved: true } : STORED_BLOCK_POLICY)
    return document as unknown as FieldStorageValue
  }
  for (const row of historyRows) {
    const ref = normalizedRef({ entityType: backupText(row.entityType, 'entityType'), entityId: backupText(row.entityId, 'entityId') })
    const { pinned, source, values: history, block } = await readRevisionValues(row as RevisionRow, ref, registry, resolve, omitted, true)
    if ((row.kind !== 'revision' && row.kind !== 'autosave') || await fieldsRequestHash(source) !== await fieldsRequestHash(history)) {
      throw new FieldsLifecycleError('backup-invalid', 'fields history cannot be preserved completely')
    }
    revisions.push(Object.freeze({ id: backupText(row.id, 'id'), ref, kind: row.kind, parentRevisionId: backupText(row.parentRevisionId, 'parentRevisionId'),
      ...(row.parentAutosaveId == null ? {} : { parentAutosaveId: backupText(row.parentAutosaveId, 'parentAutosaveId') }),
      ...(row.retentionClass == null ? {} : { retentionClass: backupText(row.retentionClass, 'retentionClass', 128) }),
      definitionVersions: pinned, values: history as FieldStorageValue,
      ...(block === undefined ? {} : { blockDocument: await validatedDocument(block) }),
      createdAt: iso(row.createdAt, 'createdAt'), createdBy: backupText(row.createdBy, 'createdBy'), sourceVersion: backupText(row.sourceVersion, 'sourceVersion'),
    }))
  }
  const blockDocuments: NonNullable<FieldsBackupPayload['blockDocuments']>[number][] = []
  const reusableBlocks: NonNullable<FieldsBackupPayload['reusableBlocks']>[number][] = []
  for (const row of documentRows) {
    const pins = definitionVersions(row.definitionVersions)
    const document = await validatedDocument(row.document)
    const ref = normalizedRef({ entityType: row.entityType, entityId: backupText(row.entityId ?? row.identity, 'entityId') })
    const native = preserveMetadata ? Object.freeze({ version: positive(row.version, 'version'),
      updatedAt: iso(row.updatedAt, 'updatedAt'), updatedBy: backupText(row.updatedBy, 'updatedBy') }) : undefined
    if (row.section === 'current') {
      blockDocuments.push(Object.freeze({ ref, document, definitionVersions: pins, parentRevisionId: backupText(row.parentRevisionId, 'parentRevisionId'), ...(native ? { native } : {}) }))
    } else {
      reusableBlocks.push(Object.freeze({ id: row.identity, document, definitionVersions: pins,
        deletedAt: row.deletedAt === null ? null : iso(row.deletedAt, 'deletedAt'), ...(native ? { native } : {}) }))
    }
  }
  if (omitted.length) throw new FieldsLifecycleError('backup-invalid', 'fields backup would omit protected values')
  return Object.freeze({ revisions: Object.freeze(revisions), blockDocuments: Object.freeze(blockDocuments), reusableBlocks: Object.freeze(reusableBlocks) })
}

/** Read the complete visible Options Page backup for an adopter-owned snapshot. */
export async function exportOptionsPageBackup(db: FieldsReader, key: string, context: FieldsContext): Promise<FieldsBackupPayload> {
  if (typeof key !== 'string' || !/^[a-z][a-z0-9_-]{0,127}$/.test(key)) {
    throw new FieldsLifecycleError('validation', 'options page key must be normalized', 'key')
  }
  const ref = Object.freeze({ entityType: 'options', entityId: key })
  const authorized = await assertFieldsAuthorized(context, 'manageDefinitions', { entityType: 'fields-options-definition', entityId: key })
  await assertFieldsAuthorized(context, 'read', ref)
  await assertDefinitionMigration(context, ['options'])
  const [page] = await execute<OptionCurrentRow>(db, sql`SELECT key, definition FROM field_options_definitions
    WHERE key = ${key} AND active = true AND origin IN ('db', 'import') AND (host_session_id IS NULL OR EXISTS (
      SELECT 1 FROM fields_import_journal j WHERE j.host_session_id = field_options_definitions.host_session_id AND j.state = 'published'
    )) LIMIT 1`)
  if (!page) throw new FieldsLifecycleError('not-found', 'options page is unavailable')
  const definition = __optionsLifecycleInternals.normalizeOptionsPage(parseJson(page.definition, 'options definition') as OptionsPageDefinition)
  if (definition.key !== key) throw new FieldsLifecycleError('backup-invalid', 'options definition key is inconsistent')
  assertCapability(authorized, definition.manageCapability)

  const registry = context.fieldTypeRegistry ?? createFieldTypeRegistry()
  const definitions = new Map<string, FieldGroup>()
  const resolve: ResolveGroupVersion = async (groupKey, revision) => {
    const pin = JSON.stringify([groupKey, revision])
    const known = definitions.get(pin)
    if (known) return known
    const [row] = await execute<GroupVersionRow>(db, sql`SELECT ${groupVersionColumns} FROM field_definition_versions
      WHERE group_key = ${groupKey} AND revision = ${revision} AND ${visibleGroupVersions} LIMIT 1`)
    if (!row) throw new FieldsLifecycleError('backup-invalid', 'options backup has an unavailable immutable group')
    const group = parseGroup(row.definition, registry)
    definitions.set(pin, group)
    return group
  }
  const maxRows = 20_000
  const [nodes, history] = await Promise.all([readNodes(db, oneRef(ref), maxRows + 1), readRevisions(db, oneRef(ref), maxRows + 1)])
  if (nodes.length > maxRows || history.length > maxRows) throw new FieldsLifecycleError('too-large', 'options backup exceeds the row limit')
  const omissions: ExportOmission[] = []
  const current = await exportEntityValues(nodes, ref, registry, resolve, omissions)
  const values = Object.entries(current.values).map(([groupKey, value]) => Object.freeze({
    ref, groupKey, definitionRevision: current.definitionVersions[groupKey]!, values: value as FieldStorageValue,
  }))
  const revisions: FieldsBackupRevisionSnapshot[] = []
  for (const row of history) {
    const { pinned, source, values: revisionValues, block } = await readRevisionValues(row, ref, registry, resolve, omissions)
    if ((row.kind !== 'revision' && row.kind !== 'autosave') || await fieldsRequestHash(source) !== await fieldsRequestHash(revisionValues)) {
      throw new FieldsLifecycleError('backup-invalid', 'options revision cannot be preserved completely')
    }
    revisions.push(Object.freeze({
      id: backupText(row.id, 'id'), ref, parentRevisionId: backupText(row.parentRevisionId, 'parentRevisionId'), kind: row.kind,
      ...(row.parentAutosaveId === null ? {} : { parentAutosaveId: backupText(row.parentAutosaveId, 'parentAutosaveId') }),
      ...(row.retentionClass === null ? {} : { retentionClass: backupText(row.retentionClass, 'retentionClass', 128) }),
      definitionVersions: pinned, values: revisionValues as FieldStorageValue,
      ...(block === undefined ? {} : { blockDocument: block as unknown as FieldStorageValue }),
      createdAt: iso(row.createdAt, 'createdAt'), createdBy: backupText(row.createdBy, 'createdBy'),
      sourceVersion: backupText(String(row.sourceVersion), 'sourceVersion'),
    }))
  }
  if (omissions.length > 0) throw new FieldsLifecycleError('backup-invalid', 'options backup would omit protected values')
  return Object.freeze({ version: 1, optionsDefinitions: Object.freeze([Object.freeze({ key, definition, active: true })]),
    values: Object.freeze(values), revisions: Object.freeze(revisions) })
}

export async function exportFields(db: FieldsReader, selection: FieldsExportSelection, context: FieldsContext): Promise<FieldsExportManifest> {
  return readFields(db, selection, context, false)
}

/** Format an official D1 corpus from a host-owned, verified read snapshot. */
export async function exportFieldsD1(db: FieldsReader, selection: FieldsExportSelection, context: FieldsContext): Promise<FieldsExportManifest> {
  return readFields(db, selection, context, true)
}

async function readFields(
  db: FieldsReader,
  selection: FieldsExportSelection,
  context: FieldsContext,
  d1: boolean,
): Promise<FieldsExportManifest> {
  requireAuthorizedFieldsContext(context)
  await assertOldFieldsMoved(db, db, d1)
  const registry = context.fieldTypeRegistry ?? createFieldTypeRegistry()
  const omissions: ExportOmission[] = []
  const requested = selection.groups === undefined ? null : [...new Set(selection.groups.map(normalizedGroupKey))].sort()
  for (const key of requested ?? ['*']) {
    await assertFieldsAuthorized(context, 'manageDefinitions', { entityType: 'fields-group-definition', entityId: key })
  }
  const entities = (selection.entities ?? []).map(normalizedRef)
  if (entities.length > 10_000) throw new FieldsLifecycleError('too-large', `one file takes at most 10,000 records, and these are ${entities.length}. Export them in parts`, 'records')
  const readable: EntityRef[] = []
  for (const entity of entities) {
    try {
      await assertFieldsAuthorized(context, 'read', entity)
      readable.push(entity)
    } catch {
      omissions.push(Object.freeze({ sourceRef: entity, fieldPath: Object.freeze(['*']) as FieldPath, reason: 'unauthorized' }))
    }
  }
  if (selection.includeOptions) await assertFieldsAuthorized(context, 'manageDefinitions', { entityType: 'fields-options-definition', entityId: '*' })
  if (selection.includeBlocks) await assertFieldsAuthorized(context, 'manageDefinitions', { entityType: 'fields-block-definition', entityId: '*' })

  const list = d1
    ? (keys: readonly string[]) => sql`SELECT value FROM json_each(${d1KeySet(keys)})`
    : (keys: readonly string[]) => sql.join(keys.map((key) => sql`${key}`), sql`, `)
  const groupClause = requested === null ? sql`` : sql`AND key IN (${requested.length ? list(requested) : sql`SELECT NULL`})`
  const currentRows = await execute<GroupCurrentRow>(db, sql`SELECT key,definition,current_revision AS "currentRevision"
    FROM field_group_definitions WHERE (host_session_id IS NULL OR EXISTS (
      SELECT 1 FROM fields_import_journal j WHERE j.host_session_id = field_group_definitions.host_session_id AND j.state = 'published'
    )) ${groupClause} ORDER BY key`)
  const groups = currentRows.map((row) => parseGroup(row.definition, registry))
  const keys = groups.map(({ key }) => key)
  const versionRows = keys.length ? await execute<GroupVersionRow>(db, sql`SELECT ${groupVersionColumns}
    FROM field_definition_versions WHERE group_key IN (${list(keys)}) AND ${visibleGroupVersions} ORDER BY group_key,revision`) : []
  const versions = versionRows.map(row => exportedVersion(row, registry))

  const optionPages: OptionsPageDefinition[] = []
  if (selection.includeOptions) {
    const rows = await execute<OptionCurrentRow>(db, sql`SELECT key,definition FROM field_options_definitions
      WHERE active = true AND (host_session_id IS NULL OR EXISTS (
        SELECT 1 FROM fields_import_journal j WHERE j.host_session_id = field_options_definitions.host_session_id AND j.state = 'published'
      )) ORDER BY key`)
    for (const row of rows) optionPages.push(__optionsLifecycleInternals.normalizeOptionsPage(parseJson(row.definition, 'options definition') as never))
  }

  const blocks: FieldBlockDefinition[] = []
  const blockVersions: FieldBlockDefinitionVersionExport[] = []
  if (selection.includeBlocks) {
    const current = await execute<BlockCurrentRow>(db, sql`SELECT key,definition FROM field_block_definitions
      WHERE active = true AND (host_session_id IS NULL OR EXISTS (
        SELECT 1 FROM fields_import_journal j WHERE j.host_session_id = field_block_definitions.host_session_id AND j.state = 'published'
      )) ORDER BY key`)
    for (const row of current) blocks.push(__fieldBlockLifecycleInternals.normalizeDefinition(parseJson(row.definition, 'block definition') as never))
    const rows = await execute<BlockVersionRow>(db, sql`SELECT block_key AS "blockKey",revision,canonical_hash AS "canonicalHash",
      definition,created_at AS "createdAt",origin FROM field_block_definition_versions WHERE (host_session_id IS NULL OR EXISTS (
        SELECT 1 FROM fields_import_journal j WHERE j.host_session_id = field_block_definition_versions.host_session_id AND j.state = 'published'
      )) ORDER BY block_key,revision`)
    for (const row of rows) blockVersions.push(Object.freeze({
      blockKey: row.blockKey, revision: positive(row.revision, 'block revision'), canonicalHash: String(row.canonicalHash),
      definition: __fieldBlockLifecycleInternals.normalizeDefinition(parseJson(row.definition, 'block version') as never),
      createdAt: iso(row.createdAt, 'block createdAt'), origin: row.origin,
    }))
  }

  const optionRefs = new Map<string, EntityRef>()
  const deniedOptions = new Map<string, ExportOmission>()
  for (const page of optionPages) {
    const ref = Object.freeze({ entityType: 'options', entityId: page.key })
    try {
      await assertFieldsAuthorized(context, 'read', ref)
      optionRefs.set(page.key, ref)
    } catch {
      deniedOptions.set(page.key, Object.freeze({ sourceRef: ref, fieldPath: Object.freeze(['*']) as FieldPath, reason: 'unauthorized' }))
    }
  }

  const allRefs = [...readable, ...optionRefs.values()]
  const d1Nodes = d1 && allRefs.length ? await readNodes(db, refSet(allRefs)) : []
  const d1Revisions = d1 && selection.includeRevisions && readable.length ? await readRevisions(db, refSet(readable)) : []
  const d1Documents = d1 && selection.includeBlocks && readable.length ? await readDocuments(db, refSet(readable)) : []
  const nodesByEntity = groupRowsByEntity(d1Nodes)
  const revisionsByEntity = groupRowsByEntity(d1Revisions)
  const documentsByEntity = groupRowsByEntity(d1Documents)

  const pinKey = (key: string, revision: number) => JSON.stringify([key, revision])
  const definitions = new Map(versions.map((item) => [pinKey(item.groupKey, item.revision), item.definition]))
  if (d1) {
    const pins = new Set<string>()
    for (const row of d1Nodes) pins.add(pinKey(row.groupKey, positive(row.definitionRevision, 'node definition revision')))
    for (const row of d1Revisions) {
      for (const [key, revision] of Object.entries(definitionVersions(row.definitionVersions))) pins.add(pinKey(key, revision))
    }
    const missing = [...pins].filter((key) => !definitions.has(key))
    if (missing.length) {
      const rows = await execute<GroupVersionRow>(db, sql`SELECT ${groupVersionColumns} FROM field_definition_versions
        WHERE (group_key, revision) IN (
          SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]')
          FROM json_each(${d1KeySet(missing.map((key) => JSON.parse(key) as unknown))})
        ) AND ${visibleGroupVersions} ORDER BY group_key,revision`)
      for (const row of rows) {
        const version = exportedVersion(row, registry)
        await assertFieldsAuthorized(context, 'manageDefinitions', { entityType: 'fields-group-definition', entityId: version.groupKey })
        definitions.set(pinKey(version.groupKey, version.revision), version.definition)
        versions.push(version)
      }
    }
  }

  await collectPortableCloneVersions(db, versions, registry, context, d1)
  let project = createPortableCloneProjector(versions)
  const resolve: ResolveGroupVersion = async (key, revision) => {
    const pin = pinKey(key, revision)
    const known = definitions.get(pin)
    if (known) return project(known)
    // A clone source collected by digest is already listed (and authorized); list each version once.
    const listed = versions.find(version => version.groupKey === key && version.revision === revision)
    if (listed) {
      definitions.set(pin, listed.definition)
      return project(listed.definition)
    }
    if (!d1) {
      const [row] = await execute<GroupVersionRow>(db, sql`SELECT ${groupVersionColumns} FROM field_definition_versions
        WHERE group_key = ${key} AND revision = ${revision} AND ${visibleGroupVersions} LIMIT 1`)
      if (row) {
        await assertFieldsAuthorized(context, 'manageDefinitions', { entityType: 'fields-group-definition', entityId: key })
        const { definition } = exportedVersion(row, registry)
        definitions.set(pin, definition)
        versions.push(exportedVersion(row, registry))
        await collectPortableCloneVersions(db, versions, registry, context, d1)
        project = createPortableCloneProjector(versions)
        return project(definition)
      }
    }
    throw new Error(`immutable field definition missing: ${key}@${revision}`)
  }

  const readValues = async (ref: EntityRef) => {
    const rows = d1 ? nodesByEntity.get(refKey(ref)) ?? [] : await readNodes(db, oneRef(ref))
    return exportEntityValues(rows, ref, registry, resolve, omissions)
  }
  const entityExports: NonNullable<FieldsExportManifest['entities']>[number][] = []
  for (const ref of readable) entityExports.push(Object.freeze({ sourceRef: ref, ...await readValues(ref) }))

  const revisions: FieldsRevisionExport[] = []
  if (selection.includeRevisions) {
    for (const entity of readable) {
      const rows = d1 ? revisionsByEntity.get(refKey(entity)) ?? [] : await readRevisions(db, oneRef(entity))
      for (const row of rows) {
        const { pinned, values, block } = await readRevisionValues(row, entity, registry, resolve, omissions)
        const sourceVersion = parseTransferRevisionSourceVersion(row.sourceVersion)
        if (sourceVersion === undefined) throw new Error('revision sourceVersion is invalid')
        revisions.push(Object.freeze({
          sourceRevisionKey: row.id, sourceRef: entity, parentRevisionKey: row.parentRevisionId, definitionVersions: pinned,
          values, ...(block ? { blockDocument: block } : {}), createdAt: iso(row.createdAt, 'revision createdAt'),
          createdBySourceId: row.createdBy, sourceVersion,
        }))
      }
    }
  }

  const options: NonNullable<FieldsExportManifest['options']>[number][] = []
  for (const page of optionPages) {
    const ref = optionRefs.get(page.key)
    if (ref) options.push(Object.freeze({ pageKey: page.key, ...await readValues(ref), revision: 1 }))
    else {
      const denied = deniedOptions.get(page.key)
      if (denied) omissions.push(denied)
    }
  }

  const blockDocuments: NonNullable<FieldsExportManifest['blockDocuments']>[number][] = []
  if (selection.includeBlocks) {
    for (const entity of readable) {
      const [row] = d1 ? documentsByEntity.get(refKey(entity)) ?? [] : await readDocuments(db, oneRef(entity))
      if (row) blockDocuments.push(Object.freeze({
        sourceRef: entity, document: parseBlockDocument(JSON.stringify(parseJson(row.document, 'block document')), STORED_BLOCK_POLICY),
        version: String(row.version), definitionVersions: definitionVersions(row.definitionVersions),
      }))
    }
  }

  return Object.freeze({
    version: 1,
    definitions: Object.freeze({
      groups: Object.freeze(groups), versions: Object.freeze(versions.sort((left, right) =>
        left.groupKey.localeCompare(right.groupKey) || left.revision - right.revision)), optionsPages: Object.freeze(optionPages),
      blocks: Object.freeze(blocks), blockVersions: Object.freeze(blockVersions),
    }),
    ...(entityExports.length ? { entities: Object.freeze(entityExports) } : {}),
    ...(revisions.length ? { revisions: Object.freeze(revisions) } : {}),
    ...(options.length ? { options: Object.freeze(options) } : {}),
    ...(blockDocuments.length ? { blockDocuments: Object.freeze(blockDocuments) } : {}),
    omissions: Object.freeze(omissions),
  })
}

