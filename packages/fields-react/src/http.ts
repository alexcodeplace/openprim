import type { FieldDefinitionImpact, FieldGroup, FieldGroupChangeStrategy, FieldGroupPatch, GroupedValues, RecordRef, ResolvedFieldGroup, StoredValues } from '@openprim/fields'
import type { EditableValues } from '@openprim/fields/http'
import { httpCalls, type HttpOptions } from '@openprim/util/calls/browser'

export type { EditableValues }

export interface FieldsClient {
  /** The values of a record, and the groups that it has fields from. */
  getValues(record: RecordRef): Promise<EditableValues>
  /** With the `version` of `getValues`, it does not overwrite what somebody else saved in the meantime. */
  setValues(record: RecordRef, values: GroupedValues, options?: { version?: string }): Promise<StoredValues>
  /** The groups that this person may change. */
  listGroups(): Promise<ResolvedFieldGroup[]>
  createGroup(definition: FieldGroup): Promise<ResolvedFieldGroup>
  /** What a change would do to stored values. Give its `token` to `applyGroupChange`. */
  previewGroupChange(change: { key: string; expectedVersion: number; patch: FieldGroupPatch; strategy: FieldGroupChangeStrategy }): Promise<FieldDefinitionImpact>
  /** Makes the change of a preview, unless something is different by now. */
  applyGroupChange(change: { key: string; impactToken: string; strategy: FieldGroupChangeStrategy }): Promise<ResolvedFieldGroup | null>
}

/** The client for `handleFields` of `@openprim/fields/http` at this address. Make it once, outside your components. */
export function httpFields(url: string, options?: HttpOptions): FieldsClient {
  const { read, write } = httpCalls(url, options)
  return {
    getValues: (record) => read('getValues', { record }),
    setValues: (record, values, { version } = {}) => write('setValues', { record, values, version }),
    listGroups: () => read('listGroups'),
    createGroup: (definition) => write('createGroup', { definition }),
    previewGroupChange: (change) => write('previewGroupChange', change),
    applyGroupChange: (change) => write('applyGroupChange', change),
  }
}
