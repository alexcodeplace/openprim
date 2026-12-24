import { isD1Client } from '@openprim/db/locking'
import { batchOnce, changedMeanwhile, together } from '@openprim/db/one-write'
import type { D1Client, D1PreparedContribution } from '@openprim/db/d1'
import type { FieldsDb, RecordRef } from '@openprim/fields'
import {
  continueFieldsImport, getFieldsImport, previewFieldsImport, publishFieldsImport, startFieldsImport, undoFieldsImport,
  type FieldsImportOptions, type FieldsImportPreview, type FieldsImportRemappers,
} from '@openprim/fields/migrate'
import { assertCan, type Actor } from '@openprim/util/actor'
import { sql } from 'drizzle-orm'
import type { ContentArchive } from './export.js'
import type { ContentOperationError } from './headless.js'
import * as engine from './import.js'
import type { ContentExportBundle, ContentImportAuthorization, ContentImportCommand, ContentImportSession, OnContentImportChange } from './import.js'
import { UUID_RE, type ContentMediaRef, type Sanitize } from './model.js'
import { inTransaction, type Reader } from './one-write.js'
import type { ContentDb } from './query.js'
import { resolveContentTypes } from './registry.js'
import type { ContentSchema, ContentTransaction } from './schema.js'

/** The same options for every step of an import. */
export interface ImportOptions {
  /** Cleans the HTML of entries and their versions, and the rich text of fields. Without it, a text that has HTML is refused. */
  sanitize?: Sanitize
  /** Whether an entry may have this picture here. Needed when an entry has one. */
  mayUseMedia?(media: ContentMediaRef): boolean | Promise<boolean>
  /**
   * Who may do it. Without it, the person needs `content.import`, and of each type the rights that its part of the import takes: to change
   * the type, to create, change and publish entries, to manage terms, and to delete what an undo would take away.
   */
  authorization?: ContentImportAuthorization
  /** Returns queries of yours when the import is published or undone. They are saved together with it, or not at all. */
  onChange?: OnContentImportChange
  /** Brings the fields and blocks of the file, too. These are the options of `@openprim/fields/migrate`. */
  fields?: ImportFieldsOptions
}

export interface ImportFieldsOptions extends Omit<FieldsImportOptions, 'sanitize'> {
  /** The type of record that the fields of entries are saved under. `content` when you leave it out. */
  recordType?: string
  /** Finds what fields refer to here, apart from the entries and terms of the file. */
  remap?: Partial<FieldsImportRemappers>
}

export interface StartImportOptions extends ImportOptions {
  /** A UUID of yours. The same call with the same id gives the import that exists. */
  id?: string
  /**
   * What happens to a type, term or entry that is here already. `refuse` stops the import, `keep` leaves it as it is, with its fields, blocks
   * and versions, and `replace` takes what the file has. `refuse` when you leave it out. A type, status or group that is the same here is no
   * conflict.
   */
  onConflict?: 'refuse' | 'keep' | 'replace'
}

export interface ImportJob {
  id: string
  /**
   * `applying`: continue it. `staged`: everything is here, and nobody sees it until it is published. `publishing` and `undoing`: make the
   * same call again until it is `published` or `undone`.
   */
  state: 'applying' | 'staged' | 'publishing' | 'published' | 'undoing' | 'undone'
}

export interface ImportPreview {
  counts: Readonly<Record<string, number>>
  /** What stops the import. */
  conflicts: readonly ContentOperationError[]
  /** Why D1 cannot take the file, with the size or the number of statements. It is there when nothing else stops the import. */
  tooBig?: string
  /** The same for fields. Here, `exists` stops the import only with `refuse`. */
  fields?: FieldsImportPreview
}

const LIMITS = { maxBytes: 100_000_000, maxDefinitions: 1_000, maxEntries: 100_000, maxRevisions: 1_000_000, batchSize: 100 }
const POLICIES = { refuse: 'reject', keep: 'preserve', replace: 'mappedReplacement' } as const
const JOB_STATES: Record<ContentImportSession['state'], ImportJob['state']> = {
  validated: 'applying', applying: 'applying', staged: 'staged', published: 'published', failed: 'undone', rolledBack: 'undone', reversing: 'undoing', reversed: 'undone',
}
/** Is stored with the import, so that no step can forget the fields. */
const SCOPES = { content: 'content', withFields: 'content with fields' } as const
const journal = engine.createDbContentImportJournal()

/** What `startImport` would do, and what stops it. */
export async function previewImport(db: ContentDb, actor: Actor, file: ContentArchive, options: StartImportOptions = {}): Promise<ImportPreview> {
  const { bundle, scope, fields } = await open(file, options), { onConflict = 'refuse' } = options
  const authorization = authorizationOf(options), input = { scope, conflictPolicy: POLICIES[onConflict] }
  const { plan: { counts, conflicts, mappings }, tooBig } = isD1Client(db) ? await engine.previewContentImportD1(db, actor, authorization, bundle, input)
    : { plan: await inTransaction(db, (reader) => engine.planContentImport(reader, actor, authorization, bundle, input)), tooBig: undefined }
  const content = { counts, conflicts, ...(tooBig ? { tooBig } : {}) }
  if (!fields) return content
  const fieldsInput = { file: fields.file, onConflict, types: [fields.recordType], ...await entriesHere(db, mappings, fields, onConflict), remap: remapOf(mappings, fields) }
  return { ...content, fields: await previewFieldsImport(fieldsOf(db), actor, fieldsInput, fields.options) }
}

/**
 * Starts to bring a file of `exportContent` here: types, statuses, terms, entries and their versions, and with `fields` their fields and
 * blocks. Continue it until it is `staged`. Nobody sees any of it until `publishImport`.
 */
export async function startImport(db: ContentDb, actor: Actor, file: ContentArchive, { id = crypto.randomUUID(), onConflict = 'refuse', ...options }: StartImportOptions = {}): Promise<ImportJob> {
  if (!UUID_RE.test(id)) throw new engine.ContentImportError('validation', 'must be a UUID', 'id')
  const { bundle, scope, fields } = await open(file, options), hash = await engine.contentFileHash(bundle), operationId = crypto.randomUUID(), authorization = authorizationOf(options)
  return asOne(db, async (client) => {
    const known = await sessionOf(client, actor, id, options)
    if (known) {
      if (known.manifestHash !== hash || hasFields(known) !== Boolean(fields)) throw new engine.ContentImportError('conflict', 'this id belongs to the import of another file', 'id')
      return jobOf(client, actor, known, options)
    }
    const session = await step(client, actor, options, operationId, async (reader) => {
      const plan = await engine.planContentImport(reader, actor, authorization, bundle, { scope, conflictPolicy: POLICIES[onConflict] })
      if (plan.conflicts.length > 0) {
        throw new engine.ContentImportError('conflict', plan.conflicts.slice(0, 5).map(({ message }) => message).join('; ') + (plan.conflicts.length > 5 ? ` and ${plan.conflicts.length - 5} more` : ''), 'file')
      }
      const input = { plan, staging: { hostSessionId: id, visibility: 'hiddenUntilPublish' }, operationId } as const
      return {
        postgres: (tx) => engine.startContentImport(tx, actor, journal, authorization, bundle, input),
        d1: (d1) => engine.prepareStartContentImportD1(d1, actor, authorization, bundle, input),
      }
    })
    if (fields) {
      const here = await entriesHere(client, session.mappings, fields, onConflict)
      await startFieldsImport(fieldsOf(client), actor, { id, onConflict, file: fields.file, types: [fields.recordType], ...here, remap: remapOf(session.mappings, fields) }, fields.options)
    }
    return { id, state: 'applying' }
  })
}

/** The import with this id, or `null`. */
export async function getImport(db: ContentDb, actor: Actor, id: string, options: ImportOptions = {}): Promise<ImportJob | null> {
  const session = await sessionOf(db, actor, id, options)
  return session ? jobOf(db, actor, session, options) : null
}

/** Brings the next part of the file, which has to be the one that the import was started with. Call it again while the state is `applying`. */
export async function continueImport(db: ContentDb, actor: Actor, id: string, file: ContentArchive, options: ImportOptions = {}): Promise<ImportJob> {
  const { bundle, fields } = await open(file, options), operationId = crypto.randomUUID(), authorization = authorizationOf(options), deps = dependenciesOf(options)
  return asOne(db, async (client) => {
    const session = await takeTurn(client, actor, id, options)
    if (session.manifestHash !== await engine.contentFileHash(bundle) || (fields && !hasFields(session))) throw new engine.ContentImportError('conflict', 'this is not the file that the import was started with', 'file')
    if (JOB_STATES[session.state] === 'applying') {
      const next = await step(client, actor, options, operationId, async () => ({
        postgres: (tx) => engine.resumeContentImport(tx, actor, journal, authorization, bundle, id, commandFor(session, operationId), deps),
        d1: (d1) => engine.prepareResumeContentImportD1(d1, actor, authorization, bundle, id, commandFor(session, operationId), deps),
      }))
      // On D1 nothing is written yet, so the fields are as they were. They come when the entries are here.
      return next.state === 'staged' && !hasFields(next) ? { id, state: 'staged' } : { id, state: 'applying' }
    }
    if (session.state !== 'staged' || !hasFields(session)) return jobOf(client, actor, session, options)
    if (!fields) throw new engine.ContentImportError('validation', 'this import has fields, and the file has none', 'file')
    const { state } = await continueFieldsImport(fieldsOf(client), actor, { id, file: fields.file }, fields.options)
    return { id, state }
  })
}

/** Everybody sees it from now on, all of it at the same moment. The same call does nothing the second time. */
export function publishImport(db: ContentDb, actor: Actor, id: string, options: ImportOptions = {}): Promise<ImportJob> {
  const operationId = crypto.randomUUID(), authorization = authorizationOf(options)
  return asOne(db, async (client) => {
    const session = await takeTurn(client, actor, id, options), state = JOB_STATES[session.state]
    if (state === 'published') return jobOf(client, actor, session, options)
    if (state !== 'staged') throw new engine.ContentImportError('stale-journal', state === 'applying' ? 'the import is not complete yet, continue it first' : 'the import was undone')
    await step(client, actor, options, operationId, async () => ({
      event: 'published',
      postgres: (tx) => engine.publishContentImport(tx, actor, journal, authorization, options.onChange, id, commandFor(session, operationId)),
      d1: (d1) => engine.preparePublishContentImportD1(d1, actor, authorization, id, commandFor(session, operationId)),
    }))
    if (hasFields(session)) await publishFieldsImport(fieldsOf(client), actor, { id }, fieldsOptionsOf(options)!)
    return { id, state: 'published' }
  })
}

/**
 * Takes the import back, before or after it was published. After that, everything is as it was, so it refuses when somebody changed
 * something of it since, or uses a type, status or field that came with it.
 */
export function undoImport(db: ContentDb, actor: Actor, id: string, options: ImportOptions = {}): Promise<ImportJob> {
  const operationId = crypto.randomUUID(), authorization = authorizationOf(options)
  return asOne(db, async (client) => {
    const session = await takeTurn(client, actor, id, options), command = commandFor(session, operationId)
    if (JOB_STATES[session.state] === 'undone') return { id, state: 'undone' }
    await step(client, actor, options, operationId, async (reader) => {
      if (session.state !== 'published') return {
        event: 'rolledBack',
        postgres: (tx) => engine.rollbackContentImport(tx, actor, journal, authorization, options.onChange, id, command),
        d1: (d1) => engine.prepareRollbackContentImportD1(d1, actor, authorization, id, command),
      }
      const input = { scope: session.scope, requiredAuthority: session.requiredAuthority, expectedPolicyVersion: session.authorizationPolicyVersion }
      const back = await (isD1Client(client) ? engine.planPublishedContentImportReverseD1(client, actor, authorization, id, input)
        : engine.planPublishedContentImportReverse(reader as ContentTransaction, actor, journal, authorization, id, input))
      const reverse = { ...command, expectedReversePlanHash: back.reversePlanHash, expectedPublishedCorpusVersion: back.publishedCorpusVersion }
      return {
        event: 'reversed',
        postgres: (tx) => engine.reversePublishedContentImport(tx, actor, journal, authorization, options.onChange, back, reverse),
        d1: (d1) => engine.prepareReversePublishedContentImportD1(d1, actor, authorization, back, reverse),
      }
    })
    if (hasFields(session)) await undoFieldsImport(fieldsOf(client), actor, { id }, fieldsOptionsOf(options)!)
    return { id, state: 'undone' }
  })
}

type Client = D1Client<ContentSchema>
interface Next {
  /** What `onChange` hears on D1. PostgreSQL tells it by itself. */
  event?: 'published' | 'rolledBack' | 'reversed'
  postgres(tx: ContentTransaction): Promise<ContentImportSession>
  d1(client: Client): Promise<D1PreparedContribution<ContentImportSession> & { readonly affectedCounts?: Readonly<Record<string, number>> }>
}

/** The content part of a step: in the transaction, or in the batch that `asOne` sends. */
function step(db: ContentDb, actor: Actor, { onChange }: ImportOptions, operationId: string, decide: (reader: Reader) => Promise<Next>): Promise<ContentImportSession> {
  if (!isD1Client(db)) return inTransaction(db, async (tx) => (await decide(tx)).postgres(tx))
  const client: Client = db
  return batchOnce(client, async () => {
    const { event, d1 } = await decide(client), { items, result, affectedCounts } = await d1(client)
    const queries = event ? onChange?.(engine.lifecycleEvent(event, operationId, result, actor, affectedCounts ?? {})) ?? [] : []
    return { items: [...items, ...queries.map((query) => client.prepare(query))], result }
  })
}

async function asOne<T>(db: ContentDb, run: (client: ContentDb) => Promise<T>): Promise<T> {
  try {
    return await together<ContentSchema, T>(db, run)
  } catch (error) {
    if (!changedMeanwhile(error)) throw error
    throw Object.assign(new engine.ContentImportError('stale-plan', 'something else changed at the same time, or a query of onChange refused'), { cause: error })
  }
}

const hasFields = ({ scope }: ContentImportSession): boolean => scope.tenantKey === SCOPES.withFields

/** Asks for the right to import before it tells anything about it. */
async function sessionOf(db: ContentDb, actor: Actor, id: string, options: ImportOptions): Promise<ContentImportSession | undefined> {
  const reader = db as Reader, session = UUID_RE.test(id) ? await engine.readContentImport(reader, id) : undefined
  if (!session) return undefined
  await engine.assertImportAuthorized(reader, actor, authorizationOf(options), 'resume', { scope: session.scope, requiredAuthority: session.requiredAuthority })
  if (hasFields(session) && !options.fields) throw new engine.ContentImportError('validation', 'this import has fields, so every step needs the option `fields`', 'fields')
  return session
}

/** On PostgreSQL, two calls for the same import take turns. */
async function takeTurn(db: ContentDb, actor: Actor, id: string, options: ImportOptions): Promise<ContentImportSession> {
  if (!isD1Client(db) && UUID_RE.test(id)) await (db as Reader).execute(sql`SELECT import_id FROM content_import_journal WHERE import_id = ${id} FOR UPDATE`)
  const session = await sessionOf(db, actor, id, options)
  if (!session) throw new engine.ContentImportError('authorization', 'there is no import with this id', 'id')
  return session
}

async function jobOf(db: ContentDb, actor: Actor, session: ContentImportSession, options: ImportOptions): Promise<ImportJob> {
  const { id } = session, state = JOB_STATES[session.state]
  if (state !== 'staged' || !hasFields(session)) return { id, state }
  return { id, state: (await getFieldsImport(fieldsOf(db), actor, { id }, fieldsOptionsOf(options)!))?.state ?? 'applying' }
}

const commandFor = (session: ContentImportSession, operationId: string): ContentImportCommand => ({
  operationId, expectedPlanHash: session.planHash, expectedManifestHash: session.manifestHash, scope: session.scope, requiredAuthority: session.requiredAuthority,
  expectedAuthorizationPolicyVersion: session.authorizationPolicyVersion, expectedJournalVersion: session.journalVersion,
  expectedSection: session.nextSection, expectedOffset: session.nextOffset,
})

async function open({ fields: file, ...rest }: ContentArchive, options: ImportOptions) {
  if (file && !options.fields) throw new engine.ContentImportError('validation', 'the file has fields. Give the option `fields` to bring them, or take `fields` out of the file', 'fields')
  const bundle: ContentExportBundle = await engine.parseContentImport(new TextEncoder().encode(JSON.stringify(rest)), LIMITS)
  const entryIds = bundle.entries.map((entry) => (entry as { id: string }).id), ids = new Set(entryIds), recordType = options.fields?.recordType ?? 'content'
  // The rights that were asked for are those of the entries in the file.
  if (file && [...file.entities ?? [], ...file.revisions ?? [], ...file.blockDocuments ?? []].some(({ sourceRef }) => sourceRef.entityType === recordType && !ids.has(sourceRef.entityId))) {
    throw new engine.ContentImportError('validation', 'the file has fields of something that is not one of its entries', 'fields')
  }
  const fields = file && options.fields ? { file, entryIds, recordType, remap: options.fields.remap ?? {}, options: fieldsOptionsOf(options)! } : undefined
  return { bundle, fields, scope: { tenantKey: fields ? SCOPES.withFields : SCOPES.content, typeKeys: bundle.types.map((type) => (type as { key: string }).key) } }
}

function fieldsOptionsOf({ fields, sanitize }: ImportOptions): FieldsImportOptions | undefined {
  if (!fields) return undefined
  const { recordType: _recordType, remap: _remap, ...options } = fields
  return { ...options, ...(sanitize ? { sanitize } : {}) }
}

/** Both packages have their tables in the same database. */
const fieldsOf = (db: ContentDb) => db as unknown as FieldsDb

/**
 * With `keep`, an entry that is here stays as it is, also when it has no fields. With `replace`, it has only the fields and blocks of the file.
 * Nothing of the import is among the entries yet.
 */
async function entriesHere(
  db: ContentDb, mappings: ContentImportSession['mappings'], { entryIds, recordType }: { entryIds: readonly string[]; recordType: string }, onConflict: StartImportOptions['onConflict'],
): Promise<{ keepRecords?: RecordRef[]; replaceRecords?: RecordRef[] }> {
  if (onConflict !== 'keep' && onConflict !== 'replace') return {}
  const here = [...await engine.entriesHere(db as Reader, entryIds.map((id) => mappings[`entry:${id}`] ?? id))].map((id) => ({ type: recordType, id }))
  return onConflict === 'keep' ? { keepRecords: here } : { replaceRecords: here }
}

/** An entry or term that is here already has another id than in the file, and so can a version. */
function remapOf(mappings: ContentImportSession['mappings'], { recordType, remap }: { recordType: string; remap: Partial<FieldsImportRemappers> }): Partial<FieldsImportRemappers> {
  const here = (kind: 'entry' | 'term' | 'revision', id: string) => mappings[`${kind}:${id}`]
  return {
    ...remap,
    entity: async (ref) => ref.entityType === recordType ? { ...ref, entityId: here('entry', ref.entityId) ?? ref.entityId } : remap.entity ? remap.entity(ref) : ref,
    term: async (ref) => here('term', ref.id) !== undefined ? { ...ref, id: here('term', ref.id)! } : remap.term ? remap.term(ref) : ref,
    parentRevision: async (id, ref) => here('revision', id) ?? (remap.parentRevision ? remap.parentRevision(id, ref) : id),
  }
}

function dependenciesOf({ sanitize, mayUseMedia }: ImportOptions): engine.ContentImportDependencies {
  return {
    sanitize: sanitize as Sanitize,
    ...(mayUseMedia ? { capabilities: { validateMediaRef: async (media: ContentMediaRef) => { if (!await mayUseMedia(media)) throw new Error('is not available') } } } : {}),
  }
}

const authorizationOf = ({ authorization = byRights }: ImportOptions): ContentImportAuthorization => authorization

const byRights: ContentImportAuthorization = {
  async assert(db, actor, action, { requiredAuthority }) {
    assertCan(actor, 'content.import')
    // The first look at a file does not know yet what it takes. Starting asks for that.
    if (action !== 'plan') {
      const types = new Map((await resolveContentTypes(db)).map((type) => [type.key, type]))
      for (const { typeKey, branches } of requiredAuthority) {
        for (const branch of branches) assertCan(actor, types.get(typeKey)?.capabilities[branch] ?? `${typeKey}.${branch}`)
      }
    }
    return { policyVersion: 'rights' }
  },
}
