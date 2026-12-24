import { describe, expect, it } from 'vitest'
import * as api from './index.js'
import type { FieldDefinitionVersion, FieldGroup } from './index.js'

const group: FieldGroup = {
  key: 'public_group', title: 'Public group', active: true,
  location: [[{ parameter: 'contentType', operator: 'eq', value: 'article' }]], fields: [],
}
const definition: FieldDefinitionVersion['definition'] = group
void definition

describe('public surface', () => {
  it('has what the README and the guides use', () => {
    for (const name of [
      'pushSchema', 'fieldsMigrationSql', 'moveOldFields', 'fieldsSchema',
      'defineFieldGroup', 'registerFieldGroups', 'resolveFieldGroups', 'getValues', 'setValues', 'removeValues', 'queryEntities',
      'isFieldValidationError', 'isFieldAuthorizationError', 'isFieldValuesChangedError',
      'createFieldTypeRegistry', 'defineCustomField', 'validateFieldValue', 'formatFieldValue', 'evaluateConditionalLogic',
      'defineOptionsPage', 'createOptionsPage', 'getOptionsValues', 'setOptionsValues',
      'defineFieldBlock', 'createFieldBlock', 'validateBlockDocument', 'renderBlockDocument', 'getBlockDocument', 'setBlockDocument', 'deleteBlockDocument',
      'captureFieldsRevision', 'listFieldsRevisions', 'diffFieldsRevisions', 'restoreFieldsRevision',
      'exportFields', 'parseFieldsImport', 'planFieldsImport', 'startFieldsImport', 'resumeFieldsImport', 'publishFieldsImport', 'rollbackFieldsImport',
    ]) expect(api).toHaveProperty(name)
  })

  it('takes a group in its short form', () => {
    const short = api.defineFieldGroup({ key: 'specs', label: 'Specs', location: { entityType: 'product' }, fields: [{ type: 'text', key: 'material', label: 'Material' }] })
    expect(short).toMatchObject({ origin: 'code', key: 'specs', title: 'Specs', active: true, fields: [{ key: 'material', type: 'text', settings: {} }] })
    const { origin: _origin, ...full } = short
    expect(api.defineFieldGroup(full)).toEqual(short)
  })
})
