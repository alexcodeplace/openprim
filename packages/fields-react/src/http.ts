import type {
  BlockDocument, FieldBlockChangeStrategy, FieldBlockDefinition, FieldBlockDefinitionImpact, FieldBlockDefinitionPatch, FieldDefinitionImpact, FieldGroup, FieldGroupChangeStrategy, FieldGroupPatch,
  FieldsRevision, FieldsRevisionDiff, GroupedValues, OptionsPageDeactivateStrategy, OptionsPageDefinition, OptionsPageImpact, OptionsPagePatch, RecordRef, ResolvedFieldBlock, ResolvedFieldGroup,
  ResolvedOptionsPage, StoredValues,
} from '@openprim/fields'
import type { EditableBlocks, EditableOptionsPage, EditableValues } from '@openprim/fields/http'
import { httpCalls, type HttpOptions } from '@openprim/util/calls/browser'

export type { EditableBlocks, EditableOptionsPage, EditableValues }

/** A `version` is always what the call that loaded it gave. When somebody else saved since, nothing is saved. */
export interface FieldsClient {
  /** The values of a record, and the groups that it has fields from. */
  getValues(record: RecordRef): Promise<EditableValues>
  /** Without `version`, it does not look whether somebody else saved in the meantime. */
  setValues(record: RecordRef, values: GroupedValues, options?: { version?: string }): Promise<StoredValues>

  /** The blocks of a record, with the `blocks` and `groups` for `BlockDocumentEditor`. */
  getBlocks(record: RecordRef): Promise<EditableBlocks>
  setBlocks(record: RecordRef, document: BlockDocument, options: { version: string }): Promise<Pick<EditableBlocks, 'document' | 'version'>>
  removeBlocks(record: RecordRef, options: { version: string }): Promise<void>

  /** What the values and blocks of a record were, the newest first. */
  listRevisions(record: RecordRef, page?: { limit?: number; cursor?: string | null }): Promise<{ items: FieldsRevision[]; nextCursor: string | null }>
  diffRevisions(record: RecordRef, leftRevisionId: string, rightRevisionId: string): Promise<FieldsRevisionDiff>
  /** Keeps what the record is now. `version` is the one of `getValues`, also for a record with blocks. */
  saveRevision(record: RecordRef, options: { version: string }): Promise<FieldsRevision>
  /**
   * Makes the record what it was. The `revision` in the answer is what it was until now, so you can go back. `kept` names the read-only
   * fields that did not go back, because this person may not change them.
   */
  restoreRevision(record: RecordRef, revisionId: string, options: { version: string }): Promise<{ version: string; revision: FieldsRevision; kept: readonly string[] }>

  /** The options pages that this person may read or change. */
  listOptionsPages(): Promise<ResolvedOptionsPage[]>
  getOptionsPage(key: string): Promise<EditableOptionsPage>
  setOptionsValues(key: string, values: GroupedValues, options: { version: string }): Promise<{ version: string }>

  /** The groups that this person may change. */
  listGroups(): Promise<ResolvedFieldGroup[]>
  createGroup(definition: FieldGroup): Promise<ResolvedFieldGroup>
  /** What a change would do to stored values. Give its `token` to `applyGroupChange`. */
  previewGroupChange(change: { key: string; expectedVersion: number; patch: FieldGroupPatch; strategy: FieldGroupChangeStrategy }): Promise<FieldDefinitionImpact>
  /** Makes the change of a preview, unless something is different by now. */
  applyGroupChange(change: { key: string; impactToken: string; strategy: FieldGroupChangeStrategy }): Promise<ResolvedFieldGroup | null>

  /** The blocks that this person may change. */
  listBlocks(): Promise<ResolvedFieldBlock[]>
  createBlock(definition: FieldBlockDefinition): Promise<ResolvedFieldBlock>
  previewBlockChange(change: {
    key: string; expectedVersion: number; patch?: FieldBlockDefinitionPatch; deactivate?: boolean; delete?: boolean; strategy: FieldBlockChangeStrategy
  }): Promise<FieldBlockDefinitionImpact>
  applyBlockChange(change: { key: string; impactToken: string; strategy: FieldBlockChangeStrategy }): Promise<ResolvedFieldBlock | null>

  createOptionsPage(definition: OptionsPageDefinition): Promise<ResolvedOptionsPage>
  updateOptionsPage(change: { key: string; expectedVersion: number; patch: OptionsPagePatch }): Promise<ResolvedOptionsPage>
  previewOptionsPageDeactivation(change: { key: string; expectedVersion: number }): Promise<OptionsPageImpact>
  applyOptionsPageDeactivation(change: { key: string; impactToken: string; strategy: OptionsPageDeactivateStrategy }): Promise<ResolvedOptionsPage>
}

/** JSON leaves out what is `undefined`, and in a patch that takes a setting away. So it travels as `null`. */
const withCleared = <C extends { patch?: object }>(change: C): object =>
  change.patch ? { ...change, patch: Object.fromEntries(Object.entries(change.patch).map(([name, value]: [string, unknown]) => [name, value ?? null])) } : change

/** The client for `handleFields` of `@openprim/fields/http` at this address. Make it once, outside your components. */
export function httpFields(url: string, options?: HttpOptions): FieldsClient {
  // No field can have this name, because the key of a field has only small letters.
  const { read, write } = httpCalls(url, { ...options, dates: ['createdAt'] })
  return {
    getValues: (record) => read('getValues', { record }),
    setValues: (record, values, { version } = {}) => write('setValues', { record, values, version }),
    getBlocks: (record) => read('getBlocks', { record }),
    setBlocks: (record, document, { version }) => write('setBlocks', { record, document, version }),
    async removeBlocks(record, { version }) { await write('removeBlocks', { record, version }) },
    listRevisions: (record, page) => read('listRevisions', { ...page, record }),
    diffRevisions: (record, leftRevisionId, rightRevisionId) => read('diffRevisions', { record, leftRevisionId, rightRevisionId }),
    saveRevision: (record, { version }) => write('saveRevision', { record, version }),
    restoreRevision: (record, revisionId, { version }) => write('restoreRevision', { record, revisionId, version }),
    listOptionsPages: () => read('listOptionsPages'),
    getOptionsPage: (key) => read('getOptionsPage', { key }),
    setOptionsValues: (key, values, { version }) => write('setOptionsValues', { key, values, version }),
    listGroups: () => read('listGroups'),
    createGroup: (definition) => write('createGroup', { definition }),
    previewGroupChange: (change) => write('previewGroupChange', withCleared(change)),
    applyGroupChange: (change) => write('applyGroupChange', change),
    listBlocks: () => read('listBlocks'),
    createBlock: (definition) => write('createBlock', { definition }),
    previewBlockChange: (change) => write('previewBlockChange', withCleared(change)),
    applyBlockChange: (change) => write('applyBlockChange', change),
    createOptionsPage: (definition) => write('createOptionsPage', { definition }),
    updateOptionsPage: (change) => write('updateOptionsPage', withCleared(change)),
    previewOptionsPageDeactivation: (change) => write('previewOptionsPageDeactivation', change),
    applyOptionsPageDeactivation: (change) => write('applyOptionsPageDeactivation', change),
  }
}
