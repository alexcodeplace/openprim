import { describe, expect, it } from 'vitest'
import * as api from './index.js'

describe('react public surface', () => {
  it('has the editors', () => {
    for (const n of [
      'AsyncOptionSearch',
      'CompleteFieldValuesEditor',
      'createReactFieldSurfaceRegistry',
      'CustomFieldSurface',
      'COMPLETE_FIELD_TYPES',
      'FieldDefinitionListBuilder',
      'FieldGroupDefinitionBuilder',
      'OptionsPageDefinitionEditor',
      'OptionsPageValuesEditor',
      'FieldBlockDefinitionEditor',
      'BlockDocumentEditor',
      'BlockDocumentPreview',
      'FieldValidationSummary',
      'FieldsRevisionDiffView',
      'FieldsRevisionRestorePanel',
    ])
      expect(api).toHaveProperty(n)
  })
})
