import type { Actor } from '@openprim/util/actor'
import type { ContentDb } from './query.js'
import type { ImportJob } from './transfer.js'

/** An entry as the implementation knows it. `type` is the `recordType` of the call, which is `content` when you leave it out. */
export interface EntryRecord {
  readonly type: string
  readonly id: string
}

export interface EntryFields<Values = unknown, Blocks = unknown> {
  /** The values of its fields. With `recordFields` of `@openprim/fields`, a field that you leave out keeps its value, and `null` removes it. */
  readonly fields?: Values
  /** All blocks of the entry. */
  readonly blocks?: Blocks
}

/** What is true for the entry, for rules about where a field belongs. */
export interface EntryPlace {
  /** The content type, such as `article`. */
  readonly subType: string
  readonly status: string
  readonly authorId: string
  /** By the key of the taxonomy, the ids and slugs of its terms. */
  readonly taxonomy: Readonly<Record<string, readonly string[]>>
  readonly surface: 'entry'
  readonly template?: string
  readonly parentId?: string
  readonly format?: string
}

export interface EntryPartsChange {
  /** What `read` gave. Refuse another one: somebody else saved in between. Without it, the entry is new. */
  readonly version?: string
  /** An id. Keep what the entry has now under it before anything changes, also when nothing is given. */
  readonly keepAs?: string
  /** The id of the change, when the app gave one. */
  readonly operationId?: string
  /**
   * The entry was saved under this `operationId` before. Then write nothing, and refuse a part that was not given the first time.
   * `problem` calls that `other-operation`.
   */
  readonly repeated: boolean
  readonly where: EntryPlace
}

export interface EntryPartsRestore extends EntryPartsChange {
  /** The `keepAs` of the version that comes back. */
  readonly from: string
  readonly version: string
  readonly keepAs: string
}

/**
 * Loads and saves the fields and blocks of an entry, whatever they are. `recordFields` of `@openprim/fields` makes one, and you can write
 * your own. `content` hands values and blocks on and never looks inside.
 *
 * `db` is the one of `together` from `@openprim/db/one-write`. Write only through it, for example with `writeOnce`: on D1, what you
 * write in another way is saved even when the entry is not. `content` has checked the rights of the entry. Yours are up to you.
 */
export interface EntryParts<Values = unknown, Blocks = unknown> {
  /** What an entry has that has nothing. It is shown when the text is hidden. */
  readonly none: { readonly fields: Values; readonly blocks: Blocks }
  /** One `version` for fields and blocks. Whoever may not see them gets it too, so put none of their values in it. */
  read(db: ContentDb, actor: Actor, record: EntryRecord): Promise<{ readonly fields: Values; readonly blocks: Blocks; readonly version: string }>
  /** The name of the first given part that has something in it already. This person may not see it, so they can't replace it. */
  filled(db: ContentDb, actor: Actor, record: EntryRecord, given: EntryFields<Values, Blocks>, version: string): Promise<string | undefined>
  /** It is called for every save, also when nothing is given. */
  save(db: ContentDb, actor: Actor, record: EntryRecord, given: EntryFields<Values, Blocks>, change: EntryPartsChange): Promise<void>
  /**
   * Makes fields and blocks what was kept as `from`. When nothing was, they stay. It gives the names of what did not come back, because this
   * person may not change it, and the same names when it is `repeated`.
   */
  restore(db: ContentDb, actor: Actor, record: EntryRecord, change: EntryPartsRestore): Promise<readonly string[]>
  /** What an error of yours means: somebody else saved in between, or the operation id was used for something else. */
  problem(error: unknown): 'changed' | 'other-operation' | undefined
}

export interface EntryPartsImport<File = unknown> {
  readonly file: File
  /** What happens to an entry that is here already, as in `startImport`. */
  readonly onConflict: 'refuse' | 'keep' | 'replace'
  /** The `type` of the entries here. */
  readonly type: string
  /** With `keep`, the entries that are here already. They stay as they are, also when they have no fields. */
  readonly keep?: readonly EntryRecord[]
  /** With `replace`, the entries that are here already. They have only what is in the file afterwards. */
  readonly replace?: readonly EntryRecord[]
  /** The id that an entry, a term or a version of the file has here. It is undefined for what is not in the file. */
  idHere(kind: 'entry' | 'term' | 'revision', id: string): string | undefined
}

export interface EntryPartsPreview {
  readonly counts: Readonly<Record<string, number>>
  /** `kind` says what is wrong, such as `exists`, `section` in which part of the file, and `sourceKey` with what. */
  readonly conflicts: readonly { readonly section: string; readonly sourceKey: string; readonly kind: string }[]
  /** Why D1 cannot take the file. */
  readonly tooBig?: string
}

export type EntryPartsJob = Pick<ImportJob, 'state'>

/**
 * Exports and imports the fields and blocks of entries. `recordFieldsTransfer` of `@openprim/fields/migrate` makes one, and you can write
 * your own. Each step is saved together with the one of the entries, so write only through the `db` that you get, as in `EntryParts`.
 */
export interface EntryPartsTransfer<File = unknown> {
  /** How many entries one file takes. */
  readonly maxRecords: number
  /** `complete` is false when this person may not read all of it. Then nothing is exported. */
  export(db: ContentDb, actor: Actor, input: { readonly records: readonly EntryRecord[]; readonly revisions: boolean }): Promise<{ readonly file: File; readonly complete: boolean }>
  /**
   * The records that the file has something of, versions included. A file with one that is not among its entries is refused. The file can
   * come from anywhere, and this is the first call that sees it.
   */
  recordsIn(file: File): readonly EntryRecord[]
  preview(db: ContentDb, actor: Actor, input: EntryPartsImport<File>): Promise<EntryPartsPreview>
  /** Starts the import with this id. Nobody sees any of it until `publish`. */
  start(db: ContentDb, actor: Actor, input: EntryPartsImport<File> & { readonly id: string }): Promise<EntryPartsJob>
  /** Brings the next part, until the state is `staged`. */
  continue(db: ContentDb, actor: Actor, input: { readonly id: string; readonly file: File }): Promise<EntryPartsJob>
  /** Shows all of it in this one call. */
  publish(db: ContentDb, actor: Actor, input: { readonly id: string }): Promise<EntryPartsJob>
  /** Takes all of it back in this one call, before or after it was published. */
  undo(db: ContentDb, actor: Actor, input: { readonly id: string }): Promise<EntryPartsJob>
  /** `null` when there is no import with this id. */
  get(db: ContentDb, actor: Actor, input: { readonly id: string }): Promise<EntryPartsJob | null>
}
