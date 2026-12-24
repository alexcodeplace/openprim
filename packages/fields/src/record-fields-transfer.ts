import type { Executes } from '@openprim/db'
import type { Actor } from '@openprim/util/actor'
import { FieldsImportError, type FieldsExportManifest, type FieldsImportRemappers } from './import.js'
import type { RecordRef } from './model.js'
import type { FieldsDb } from './one-write.js'
import {
  continueFieldsImport, exportFields, getFieldsImport, MAX_RECORDS, previewFieldsImport, publishFieldsImport, startFieldsImport, undoFieldsImport,
  type FieldsImportInput, type FieldsImportJob, type FieldsImportOptions, type FieldsImportPreview,
} from './transfer.js'

/** The options of `exportFields` and `startFieldsImport`, the same for every step. */
export interface RecordFieldsTransferOptions extends FieldsImportOptions {
  /** Finds what fields refer to here, apart from the records of the file themselves. */
  readonly remap?: Partial<FieldsImportRemappers>
}

export interface RecordFieldsTransferInput {
  readonly file: FieldsExportManifest
  readonly onConflict: 'refuse' | 'keep' | 'replace'
  /** The type of the records. */
  readonly type: string
  /** With `keep`, the records that are here already. They stay as they are, also when they have no fields. */
  readonly keep?: readonly RecordRef[]
  /** With `replace`, the records that are here already. They have only the fields and blocks of the file afterwards. */
  readonly replace?: readonly RecordRef[]
  /** The id that a record (`entry`), a term or a version (`revision`) of the file has here. */
  idHere(kind: 'entry' | 'term' | 'revision', id: string): string | undefined
}

/**
 * Export and import of the fields and blocks of records, for a package that moves the records themselves. It fits `EntryPartsTransfer`
 * of `@openprim/content/migrate`. The rights and steps are those of `exportFields` and `startFieldsImport`.
 */
export interface RecordFieldsTransfer {
  /** How many records one file takes. */
  readonly maxRecords: number
  /** `complete` is false when this person may not read the fields of all these records. */
  export(db: Executes, actor: Actor, input: { readonly records: readonly RecordRef[]; readonly revisions: boolean }): Promise<{ file: FieldsExportManifest; complete: boolean }>
  /** The records that the file has something of, versions included. */
  recordsIn(file: FieldsExportManifest): readonly RecordRef[]
  preview(db: Executes, actor: Actor, input: RecordFieldsTransferInput): Promise<FieldsImportPreview>
  start(db: Executes, actor: Actor, input: RecordFieldsTransferInput & { readonly id: string }): Promise<FieldsImportJob>
  continue(db: Executes, actor: Actor, input: { readonly id: string; readonly file: FieldsExportManifest }): Promise<FieldsImportJob>
  publish(db: Executes, actor: Actor, input: { readonly id: string }): Promise<FieldsImportJob>
  undo(db: Executes, actor: Actor, input: { readonly id: string }): Promise<FieldsImportJob>
  get(db: Executes, actor: Actor, input: { readonly id: string }): Promise<FieldsImportJob | null>
}

/** Moves the fields and blocks of records, for `exportContent` and `startImport` of `@openprim/content/migrate`. */
export function recordFieldsTransfer({ remap = {}, ...options }: RecordFieldsTransferOptions): RecordFieldsTransfer {
  // It was next to these options once. Ignored, an export would look for records of another type and have no fields.
  if ((options as { recordType?: unknown }).recordType !== undefined) {
    throw new TypeError('the option `recordType` does nothing here. Give it to the call, for example exportContent(db, actor, { fields, recordType }) of @openprim/content/migrate')
  }
  const inputOf = ({ file, onConflict, type, keep, replace, idHere }: RecordFieldsTransferInput): FieldsImportInput => ({
    file, onConflict, types: [type], keepRecords: keep, replaceRecords: replace,
    remap: {
      ...remap,
      entity: async (ref) => ref.entityType === type ? { ...ref, entityId: idHere('entry', ref.entityId) ?? ref.entityId } : remap.entity ? remap.entity(ref) : ref,
      term: async (ref) => {
        const id = idHere('term', ref.id)
        return id !== undefined ? { ...ref, id } : remap.term ? remap.term(ref) : ref
      },
      parentRevision: async (id, ref) => idHere('revision', id) ?? (remap.parentRevision ? remap.parentRevision(id, ref) : id),
    },
  })

  return {
    maxRecords: MAX_RECORDS,

    async export(db, actor, { records, revisions }) {
      const file = await exportFields(db as FieldsDb, actor, { records, revisions, blocks: true }, options)
      return {
        // A record without fields is no conflict on a site that has it already.
        file: { ...file, entities: file.entities?.filter(({ values }) => Object.keys(values).length > 0) ?? [] },
        complete: !file.omissions.some(({ reason }) => reason === 'unauthorized'),
      }
    },

    recordsIn: (file) => [file.entities, file.revisions, file.blockDocuments].flatMap(sourcesOf),
    preview: (db, actor, input) => previewFieldsImport(db as FieldsDb, actor, inputOf(input), options),
    start: (db, actor, input) => startFieldsImport(db as FieldsDb, actor, { id: input.id, ...inputOf(input) }, options),
    continue: (db, actor, { id, file }) => continueFieldsImport(db as FieldsDb, actor, { id, file }, options),
    publish: (db, actor, { id }) => publishFieldsImport(db as FieldsDb, actor, { id }, options),
    undo: (db, actor, { id }) => undoFieldsImport(db as FieldsDb, actor, { id }, options),
    get: (db, actor, { id }) => getFieldsImport(db as FieldsDb, actor, { id }, options),
  }
}

/** This runs before the file is checked as a whole, so nothing about its shape is certain yet. */
function sourcesOf(section: unknown): RecordRef[] {
  if (section === undefined || section === null) return []
  if (!Array.isArray(section)) throw malformed()
  return section.map((item: { sourceRef?: { entityType?: unknown; entityId?: unknown } } | null) => {
    const { entityType: type, entityId: id } = item?.sourceRef ?? {}
    if (typeof type !== 'string' || typeof id !== 'string') throw malformed()
    return { type, id }
  })
}
const malformed = () => new FieldsImportError('validation', 'the file does not say which records its fields belong to', 'file')
