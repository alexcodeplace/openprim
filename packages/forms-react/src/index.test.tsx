import { describe, it, expect } from 'vitest'
import * as api from './index.js'

describe('forms-react barrel', () => {
  it('exports the public surface', () => {
    expect(typeof api.useFormSubmit).toBe('function')
    expect(typeof api.FormRenderer).toBe('function')
    expect(typeof api.useSubmissions).toBe('function')
    expect(typeof api.SubmissionsTable).toBe('function')
    expect(typeof api.httpForms).toBe('function')
  })
})
