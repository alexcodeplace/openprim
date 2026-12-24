import { isD1Client } from '@openprim/db/locking'
import { batchOnce, readTogether } from '@openprim/db/one-write'
import type { D1Client, D1PreparedContribution } from '@openprim/db/d1'
import type { Actor } from '@openprim/util/actor'
import { sql } from 'drizzle-orm'
import { createReusableBlockResolver } from './blocks.js'
import type { FieldsDefinitionOptions } from './definition-calls.js'
import { fieldsRequestHash, type CodeFieldsRegistrySnapshot } from './definition-lifecycle.js'
import * as files from './export.js'
import * as engine from './import.js'
import type {
  FieldsExportManifest, FieldsImportCommand, FieldsImportEvent, FieldsImportJournal, FieldsImportPlan, FieldsImportRemappers, OnFieldsImportChange,
} from './import.js'
import { toEntity, type RecordRef } from './model.js'
import { inTransaction, orSayChanged, type FieldsDb, type Reader } from './one-write.js'
import type { SetValuesOptions } from './record-values.js'
import type { FieldsSchema, FieldsTransaction } from './schema.js'
import { contextOf, createFieldTypeRegistry, type FieldTypeRegistry } from './types.js'

export interface FieldsExportInput {
  /** The keys of the groups. Without it, all of them. */
  groups?: readonly string[]
  /** The records whose values go into the file. */
  records?: readonly RecordRef[]
  /** Also the versions of these records. */
  revisions?: boolean
  /** Also blocks, and the block documents of these records. */
  blocks?: boolean
  /** Also options pages and their values. */
  optionsPages?: boolean
}

export interface FieldsImportInput {
  /** What `exportFields` gave. */
  file: FieldsExportManifest
  /**
   * What happens to a group, block, page or record that is here already. `refuse` stops the import, `keep` leaves it as it is, with all its
   * values, blocks and versions, and `replace` takes what the file has. `refuse` when you leave it out. A definition that is the same here is
   * no conflict.
   */
  onConflict?: 'refuse' | 'keep' | 'replace'
  /** The types of the records here. Without it, the ones in the file. */
  types?: readonly string[]
  /** With `keep`, more records of this site that stay as they are, also when they have no fields yet. */
  keepRecords?: readonly RecordRef[]
  /**
   * With `replace`, records of this site of which the file has everything, so export them with `blocks`. The values and blocks that it does
   * not have for them go away. A record that you were not allowed to export stays as it is.
   */
  replaceRecords?: readonly RecordRef[]
  /** Finds what the file refers to here: another record, person, file, term or shared block. `null` when there is none. */
  remap?: Partial<FieldsImportRemappers>
}

/** The same options for every step of an import. */
export interface FieldsImportOptions extends Omit<FieldsDefinitionOptions, 'sanitizer'> {
  /** Cleans the HTML of rich text, as in `setValues`. Without it, a file with rich text is refused. */
  readonly sanitize?: SetValuesOptions['sanitize']
  /** Returns queries of yours, for example for an audit log. They are saved together with the step, or not at all. */
  readonly onChange?: OnFieldsImportChange
}

export interface FieldsImportJob {
  id: string
  /**
   * `applying`: continue it. `staged`: everything is here, and nobody sees it until it is published. `publishing` and `undoing`: make the
   * same call again until it is `published` or `undone`.
   */
  state: 'applying' | 'staged' | 'publishing' | 'published' | 'undoing' | 'undone'
}

export interface FieldsImportPreview extends Pick<FieldsImportPlan, 'counts' | 'conflicts'> {
  /** Why D1 cannot take the file, with the size or the number of statements. It is there when nothing else stops the import. */
  tooBig?: string
}

/** How many records one file takes. */
export const MAX_RECORDS = 10_000
const LIMITS = { maxBytes: 100_000_000, maxDefinitions: 1_000, maxEntities: MAX_RECORDS, maxRevisions: 100_000, maxBlockNodes: 100_000, maxDepth: 300 }
const POLICIES = { refuse: 'reject', keep: 'preserveDestination', replace: 'replaceMapped' } as const
const PER_STEP = 100
const JOB_STATES: Record<FieldsImportJournal['state'], FieldsImportJob['state']> = {
  planned: 'applying', applying: 'applying', staged: 'staged', published: 'published',
  rollingBack: 'undoing', rolledBack: 'undone', reversing: 'undoing', reversed: 'undone', failed: 'undone',
}
const refuse = (code: engine.FieldsImportErrorCode, message: string, field?: string): never => { throw new engine.FieldsImportError(code, message, field) }

/** Groups, and on request blocks and options pages, with the values of the records that you name. Never a password. */
export function exportFields(db: FieldsDb, actor: Actor, { groups, records = [], revisions, blocks, optionsPages }: FieldsExportInput, options: FieldsDefinitionOptions): Promise<FieldsExportManifest> {
  const selection = { groups, entities: records.map(toEntity), includeRevisions: revisions, includeBlocks: blocks, includeOptions: optionsPages }
  return readTogether<FieldsSchema, FieldsExportManifest>(db, (reader) => (isD1Client(reader) ? files.exportFieldsD1 : files.exportFields)(reader, selection, contextOf(actor, options)))
}

/**
 * What `startFieldsImport` would do with the same `onConflict`. `tooBig` stops it, and every conflict but `exists`, because something would be
 * left out. `exists` stops it with `refuse`. `unauthorized` names a read-only field that `replace` would change on a record that is here,
 * which needs the right `fields.editReadOnly`.
 */
export async function previewFieldsImport(db: FieldsDb, actor: Actor, input: FieldsImportInput, options: FieldsImportOptions): Promise<FieldsImportPreview> {
  const file = await open(actor, input, options), policy = POLICIES[input.onConflict ?? 'refuse']
  if (!isD1Client(db)) {
    const { counts, conflicts } = await inTransaction(db, (tx) => file.plan(tx, policy))
    return { counts, conflicts }
  }
  const plan = await file.plan(db, policy), tooBig = blocking(plan).length ? undefined : await file.tooBig(db, plan)
  return { counts: plan.counts, conflicts: plan.conflicts, ...(tooBig ? { tooBig } : {}) }
}

/**
 * Starts to bring the fields of a file here. Nobody sees any of it until `publishFieldsImport`. With an `id` of yours, a UUID, the same call
 * gives the import that exists.
 */
export async function startFieldsImport(db: FieldsDb, actor: Actor, { id = crypto.randomUUID(), ...input }: FieldsImportInput & { id?: string }, options: FieldsImportOptions): Promise<FieldsImportJob> {
  const { onConflict = 'refuse' } = input, file = await open(actor, input, options), operationId = crypto.randomUUID()
  return step(db, actor, options, operationId, async (reader) => {
    const known = await journalOf(reader, actor, id, options)
    if (known) return known.journal.manifestHash === file.manifestHash ? known.journal : refuse('operation-conflict', 'this id belongs to the import of another file', 'id')
    const plan = await file.plan(reader, POLICIES[onConflict]), missing = blocking(plan)
    // They are looked for when nothing else is in the way.
    if (missing[0]?.kind === 'unauthorized') refuse('access-denied', engine.describeReadOnly(missing), 'file')
    if (missing.length > 0) refuse('validation', `${onConflict === 'refuse' ? 'something of the file is here already, or needs something that is not here' : 'the import would leave something out'}: ${engine.describeConflicts(missing)}`, 'file')
    const tooBig = isD1Client(db) ? await file.tooBig(db, plan) : undefined
    if (tooBig) refuse('limit', tooBig, 'file')
    const staging = { hostSessionId: id, visibility: 'hiddenUntilPublish' } as const, command = commandFor(plan, null, operationId)
    return {
      kind: 'started', plan,
      postgres: (tx) => engine.startFieldsImport(tx, plan, staging, command, file.registry, file.code, file.context, options.onChange),
      d1: (client) => engine.prepareStartFieldsImportD1(client, plan, staging, command, file.registry, file.code, file.context),
    }
  })
}

/** The import with this id, or `null`. */
export async function getFieldsImport(db: FieldsDb, actor: Actor, { id }: { id: string }, options: FieldsImportOptions): Promise<FieldsImportJob | null> {
  const known = await journalOf(db as Reader, actor, id, options)
  return known && jobOf(known.journal)
}

/** Brings the next part. Call it again while the state is `applying`. With `file`, it refuses another file than the one it was started with. */
export const continueFieldsImport = (db: FieldsDb, actor: Actor, { id, file }: { id: string; file?: FieldsExportManifest }, options: FieldsImportOptions): Promise<FieldsImportJob> =>
  stepOf(db, actor, id, options, async ({ journal, plan, command, ...by }) => {
    if (file && (await parse(file, by.registry)).manifestHash !== journal.manifestHash) refuse('operation-conflict', 'this is not the file that the import was started with', 'file')
    return journal.state !== 'planned' && journal.state !== 'applying' ? journal : {
      kind: 'batchStaged', plan,
      postgres: (tx) => engine.resumeFieldsImport(tx, id, PER_STEP, command, by.registry, by.code, by.context, options.onChange),
      d1: (client) => engine.prepareResumeFieldsImportD1(client, id, PER_STEP, command, by.registry, by.code, by.context),
    }
  })

/** Everybody sees it from now on. The same call does nothing the second time. */
export const publishFieldsImport = (db: FieldsDb, actor: Actor, { id }: { id: string }, options: FieldsImportOptions): Promise<FieldsImportJob> =>
  stepOf(db, actor, id, options, ({ journal, plan, command, ...by }) => {
    if (journal.state === 'published') return journal
    if (journal.state !== 'staged') refuse('stale-journal', JOB_STATES[journal.state] === 'applying' ? 'the import is not complete yet, continue it first' : 'the import was undone')
    return {
      kind: 'published', plan,
      postgres: (tx) => engine.publishFieldsImport(tx, id, command, by.registry, by.code, by.context, options.onChange),
      d1: (client) => engine.preparePublishFieldsImportD1(client, id, command, by.registry, by.code, by.context),
    }
  })

/**
 * Takes the import back, before or after it was published. After that, everything is as it was, so it refuses when somebody changed one of
 * these records since, or uses a definition that came with it.
 */
export const undoFieldsImport = (db: FieldsDb, actor: Actor, { id }: { id: string }, options: FieldsImportOptions): Promise<FieldsImportJob> =>
  stepOf(db, actor, id, options, async ({ journal, plan, command, registry, code, context }, reader) => {
    if (JOB_STATES[journal.state] === 'undone') return journal
    if (journal.state !== 'published') return {
      kind: 'rolledBack', plan,
      postgres: (tx) => engine.rollbackFieldsImport(tx, id, command, registry, code, context, options.onChange),
      d1: (client) => engine.prepareRollbackFieldsImportD1(client, id, command, registry, code, context),
    }
    const back = await engine.planPublishedFieldsImportReverse(reader, id, plan.scope, registry, code, context)
    const reverse = { ...command, expectedReversePlanId: back.reversePlanId, expectedPublishedValueCorpusVersion: back.publishedValueCorpusVersion }
    return {
      kind: 'reversed', plan,
      postgres: (tx) => engine.reversePublishedFieldsImport(tx, back, reverse, registry, code, context, options.onChange),
      d1: (client) => engine.prepareReversePublishedFieldsImportD1(client, back, reverse, registry, code, context),
    }
  })

type Client = D1Client<FieldsSchema>
interface Next {
  kind: FieldsImportEvent['kind']
  plan: FieldsImportPlan
  postgres(tx: FieldsTransaction): Promise<FieldsImportJournal>
  d1(client: Client): Promise<D1PreparedContribution<FieldsImportJournal>>
}
const isDone = (next: Next | FieldsImportJournal): next is FieldsImportJournal => 'importId' in next
const jobOf = ({ importId, state }: FieldsImportJournal): FieldsImportJob => ({ id: importId, state: JOB_STATES[state] })

/** One step on either database. `decide` gives the journal when there is nothing left to do. */
async function step(db: FieldsDb, actor: Actor, { onChange }: FieldsImportOptions, operationId: string, decide: (reader: Reader) => Promise<Next | FieldsImportJournal>): Promise<FieldsImportJob> {
  if (!isD1Client(db)) {
    return inTransaction(db, async (tx) => {
      const next = await decide(tx)
      return jobOf(isDone(next) ? next : await next.postgres(tx))
    })
  }
  const client: Client = db
  return orSayChanged(() => batchOnce(client, async () => {
    const next = await decide(client)
    if (isDone(next)) return { items: [], result: jobOf(next) }
    const { items, result } = await next.d1(client)
    const queries = onChange?.(engine.importEvent(next.kind, operationId, result, next.plan, actor.userId)) ?? []
    return { items: [...items, ...queries.map((query) => client.prepare(query))], result: jobOf(result) }
  }))
}

interface Opened extends Awaited<ReturnType<typeof bindings>> {
  journal: FieldsImportJournal
  plan: FieldsImportPlan
  command: FieldsImportCommand
}
function stepOf(db: FieldsDb, actor: Actor, id: string, options: FieldsImportOptions, decide: (opened: Opened, reader: Reader) => Promise<Next | FieldsImportJournal> | Next | FieldsImportJournal): Promise<FieldsImportJob> {
  const operationId = crypto.randomUUID()
  return step(db, actor, options, operationId, async (reader) => {
    // On PostgreSQL, two calls for the same import take turns.
    if (!isD1Client(db)) await reader.execute(sql`SELECT import_id FROM fields_import_journal WHERE import_id = ${id} FOR UPDATE`)
    const known = await journalOf(reader, actor, id, options)
    if (!known) return refuse('not-found', 'there is no import with this id', 'id')
    const { journal, payload: { plan } } = known
    return decide({ journal, plan, command: commandFor(plan, journal, operationId), ...await bindings(actor, options, plan.codeRegistryVersion) }, reader)
  })
}

/** Asks for the right to import before it tells anything about it. */
async function journalOf(reader: Reader, actor: Actor, id: string, options: FieldsImportOptions) {
  const known = await engine.readJournal(reader, id)
  if (known) await engine.assertScopeAuthorized(contextOf(actor, options), known.payload.plan.scope)
  return known
}

const commandFor = ({ planId, manifestHash, scope }: FieldsImportPlan, journal: FieldsImportJournal | null, operationId: string): FieldsImportCommand => ({
  operationId, expectedPlanId: planId, expectedManifestHash: manifestHash, scope,
  expectedJournalVersion: journal?.version ?? null, expectedSection: journal?.nextSection ?? null, expectedOffset: journal?.nextOffset ?? null,
})

/** What every step needs. An import that is running keeps the name that its code definitions had when it started. */
async function bindings(actor: Actor, { sanitize, ...options }: FieldsImportOptions, version = 'code') {
  const definitions = { version, groups: options.codeGroups ?? [], optionsPages: options.codePages ?? [], blocks: options.codeBlocks ?? [] }
  const code: CodeFieldsRegistrySnapshot = { ...definitions, canonicalHash: await fieldsRequestHash(definitions) }
  return { registry: options.fieldTypeRegistry ?? createFieldTypeRegistry(), code, context: contextOf(actor, { ...options, ...(sanitize ? { sanitizer: { sanitizeHtml: sanitize } } : {}) }) }
}

const parse = (file: FieldsExportManifest, registry: FieldTypeRegistry) => engine.parseFieldsImport(new TextEncoder().encode(JSON.stringify(file)), LIMITS, registry)

async function open(actor: Actor, { file, types, remap, keepRecords, replaceRecords }: FieldsImportInput, options: FieldsImportOptions) {
  const { registry, code, context } = await bindings(actor, options)
  const parsed = await parse(file, registry)
  const { entities = [], revisions = [], blockDocuments = [] } = parsed.manifest
  const entityTypes = types ?? [...new Set([...entities, ...revisions, ...blockDocuments].map(({ sourceRef }) => sourceRef.entityType))]
  if (entityTypes.length === 0) refuse('validation', 'the file has no records, so `types` has to say which types of records its definitions are for', 'types')
  const same = async <T>(value: T) => value
  const plan = (reader: Reader, policy: engine.FieldsImportConflictPolicy) => {
    // The text of a shared block is not in the file, so it has to be here.
    const shared = createReusableBlockResolver(reader), reusableBlock = async (id: string) => await shared.resolve(id, context) ? id : null
    const remappers: FieldsImportRemappers = { entity: same, user: same, media: same, term: same, reusableBlock, ...remap }
    return (isD1Client(reader as FieldsDb) ? engine.planFieldsImportD1 : engine.planFieldsImport)(reader, { tenantKey: 'site', entityTypes }, parsed, policy, remappers, registry, code, context, { keep: keepRecords, replace: replaceRecords })
  }
  const tooBig = (client: Client, plan: FieldsImportPlan) => engine.tooBigForD1(client, plan, registry, code, context)
  return { registry, code, context, manifestHash: parsed.manifestHash, plan, tooBig }
}

const blocking = ({ conflicts, policy }: FieldsImportPlan) => conflicts.filter(({ kind }) => policy === 'reject' || kind !== 'exists')
