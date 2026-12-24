import type { Executes } from '@openprim/db'
import { assertCan, type Actor } from '@openprim/util/actor'
import { EMPTY_BLOCK_DOCUMENT_VERSION, getBlockDocument, type BlockDocument } from './blocks.js'
import { FieldsLifecycleError, readFieldsReceipt } from './definition-lifecycle.js'
import { FieldValuesChangedError, isFieldValuesChangedError } from './errors.js'
import type { RecordRef } from './model.js'
import type { FieldsDb } from './one-write.js'
import { recordOptions, saveBlocks, type SaveBlocksOptions } from './record-options.js'
import { getValues, setValues, type GroupedValues, type SetValuesOptions } from './record-values.js'
import { captureFieldsRevision, isFieldsLifecycleError, listFieldsRevisions, restoreFieldsRevision } from './revisions.js'

/** The same as for `setValues` and `saveBlocks`. */
export type RecordFieldsOptions = Omit<SaveBlocksOptions, 'onChange'>

export interface RecordFieldsInput {
  /** As in `setValues`: a field that you leave out keeps its value, and `null` removes it. */
  readonly fields?: GroupedValues
  /** All blocks of the record. */
  readonly blocks?: BlockDocument
}

export interface RecordFieldsChange {
  /** What `read` gave. Without it, the record is new. */
  readonly version?: string
  /** An id of yours. What the record is now is kept under it before anything changes, also when nothing else is saved. */
  readonly keepAs?: string
  /** An id of yours for this change. */
  readonly operationId?: string
  /** This change was saved before, with the same `operationId`. Then nothing is written, and another change is an error. */
  readonly repeated?: boolean
  /** What else is true for the record, as in `setValues`. */
  readonly where?: SetValuesOptions['where']
}

export interface RecordFieldsRestore extends RecordFieldsChange {
  /** The `keepAs` of the version that comes back. */
  readonly from: string
  readonly version: string
  readonly keepAs: string
}

/**
 * The fields and blocks of a record as one thing, for a package that saves the record itself. It fits `EntryParts` of
 * `@openprim/content/fields`. `db` is any client of a database that has the tables of fields. Inside `together` of
 * `@openprim/db/one-write`, all of it is saved with the record, or not at all.
 */
export interface RecordFields {
  /** Of a record that has nothing. */
  readonly none: { readonly fields: GroupedValues; readonly blocks: BlockDocument }
  /** It does not ask who wants to read them, so check first whether they may see the record. */
  read(db: Executes, actor: Actor, record: RecordRef): Promise<{ fields: GroupedValues; blocks: BlockDocument; version: string }>
  /** The first of the given fields that has a value already, such as `about.lead`, or `blocks`. */
  filled(db: Executes, actor: Actor, record: RecordRef, given: RecordFieldsInput, version: string): Promise<string | undefined>
  /** Needs the right `fields.edit` when there is something to save, and you check whether this person may change the record. */
  save(db: Executes, actor: Actor, record: RecordRef, given: RecordFieldsInput, change: RecordFieldsChange): Promise<void>
  /**
   * Makes fields and blocks what was kept as `from`. When nothing was, they stay. It gives the names of what did not come back, as
   * `kept` of `restoreFieldsRevision` does.
   */
  restore(db: Executes, actor: Actor, record: RecordRef, change: RecordFieldsRestore): Promise<readonly string[]>
  /** `changed`: somebody else saved in between. `other-operation`: the operation id was used for something else. */
  problem(error: unknown): 'changed' | 'other-operation' | undefined
}

/** Loads, saves and restores the fields and blocks of a record, for `loadEntry` and `saveEntry` of `@openprim/content/fields`. */
export function recordFields({ sanitize, mayLink, media, fieldTypes, cloneResolver, codeBlocks, blockPolicy }: RecordFieldsOptions = {}): RecordFields {
  const rules = { sanitize, mayLink, media, fieldTypes, cloneResolver }, calling = recordOptions(rules)
  const blocksOf = (db: FieldsDb, actor: Actor, ref: RecordRef) => getBlockDocument(db, actor, { ref }, calling)

  return {
    // A new one each time, because an editor may change what it gets.
    get none() { return { fields: {}, blocks: { version: 1 as const, roots: [] } } },

    async read(client, actor, record) {
      const db = client as FieldsDb, { values, version } = await getValues(db, record, rules), current = await blocksOf(db, actor, record)
      return { fields: values, blocks: current?.document ?? { version: 1, roots: [] }, version: `${version} ${current?.version ?? EMPTY_BLOCK_DOCUMENT_VERSION}` }
    },

    async filled(client, actor, record, { fields = {}, blocks }, version) {
      assertCan(actor, 'fields.edit')
      const db = client as FieldsDb, stored = await getValues(db, record, rules)
      if (stored.version !== versionsOf(version).fields) throw new FieldValuesChangedError(record)
      for (const [group, given] of Object.entries(fields)) {
        for (const [field, value] of Object.entries(given)) {
          const there = stored.values[group]?.[field]
          if (value !== undefined && there !== undefined && there !== '') return `${group}.${field}`
        }
      }
      return blocks && (await blocksOf(db, actor, record))?.document.roots.length ? 'blocks' : undefined
    },

    async save(client, actor, record, { fields = {}, blocks }, { version, keepAs, operationId, repeated, where }) {
      const db = client as FieldsDb, seen = version === undefined ? undefined : versionsOf(version), hasFields = Object.keys(fields).length > 0
      if (repeated) {
        // A part that was not in it the first time would be saved now.
        if ((hasFields && !await wasSaved(db, operationId, 'fields')) || (blocks && !await wasSaved(db, operationId, 'blocks'))) throw otherChange()
      } else if (seen && keepAs !== undefined) {
        await captureFieldsRevision(db, actor, { ref: record, expectedVersion: seen.fields, operationId: crypto.randomUUID(), parentRevisionId: keepAs }, calling)
      } else if (seen && (await getValues(db, record, rules)).version !== seen.fields) throw new FieldValuesChangedError(record)

      if (hasFields) await setValues(db, actor, record, fields, { ...rules, version: seen?.fields, operationId: idOf(operationId, 'fields'), where })
      if (blocks) {
        // The same change has to name the same version when it is sent again.
        const parentRevisionId = keepAs ?? operationId ?? crypto.randomUUID()
        await saveBlocks(db, actor, { ref: record, document: blocks, version: seen?.blocks ?? EMPTY_BLOCK_DOCUMENT_VERSION, parentRevisionId, operationId: idOf(operationId, 'blocks') },
          { ...rules, codeBlocks, blockPolicy })
      }
    },

    async restore(client, actor, record, { from, version, keepAs, operationId, repeated }) {
      const db = client as FieldsDb
      const { items: [then] } = await listFieldsRevisions(db, actor, { ref: record, limit: 1, parentRevisionId: from }, calling)
      if (then) assertCan(actor, 'fields.edit')
      // When both were saved before, the calls below write nothing, and refuse another record, person or version.
      if (repeated && (!await wasSaved(db, operationId, 'restored') || await wasSaved(db, operationId, 'kept') !== Boolean(then))) throw otherChange()
      const command = { ref: record, expectedVersion: versionsOf(version).fields }
      await captureFieldsRevision(db, actor, { ...command, operationId: idOf(operationId, 'restored') ?? crypto.randomUUID(), parentRevisionId: keepAs }, calling)
      if (!then) return []
      // The restored fields are written down once more. That gets an id of its own, so that `keepAs` stays what was there before.
      const again = idOf(operationId, 'kept') ?? crypto.randomUUID()
      const { kept } = await restoreFieldsRevision(db, actor, { ...command, operationId: again, parentRevisionId: again, revisionId: then.id }, calling)
      return kept
    },

    problem(error) {
      if (isFieldValuesChangedError(error)) return 'changed'
      if (!isFieldsLifecycleError(error)) return undefined
      return error.code === 'stale-version' ? 'changed' : error.code === 'operation-conflict' ? 'other-operation' : undefined
    },
  }
}

/** One change writes several things down, each with an id of its own. */
type Part = 'fields' | 'blocks' | 'restored' | 'kept'
const idOf = (operationId: string | undefined, part: Part) => operationId === undefined ? undefined : `${operationId} ${part}`

async function wasSaved(db: FieldsDb, operationId: string | undefined, part: Part): Promise<boolean> {
  const id = idOf(operationId, part)
  return id !== undefined && await readFieldsReceipt(db, id) !== null
}
const otherChange = () => new FieldsLifecycleError('operation-conflict', 'operation id was already used for another change')

function versionsOf(version: string): { fields: string; blocks: string } {
  const [fields, blocks] = version.split(' ')
  if (!fields || !blocks) throw new FieldsLifecycleError('validation', 'is not from `read`', 'version')
  return { fields, blocks }
}
