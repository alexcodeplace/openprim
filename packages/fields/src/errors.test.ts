import { describe, expect, it } from 'vitest'
import {
  FieldAuthorizationError, FieldValidationError, FieldValuesChangedError,
  isFieldAuthorizationError, isFieldValidationError, isFieldValuesChangedError,
} from './errors.js'

describe('errors', () => {
  it('say what went wrong, and to whom', () => {
    expect(new FieldValidationError('attrs.material', 'is required')).toMatchObject({ field: 'attrs.material', detail: 'is required', publicError: { status: 422 } })
    expect(new FieldAuthorizationError('u1', 'fields.edit')).toMatchObject({ actorId: 'u1', action: 'fields.edit', publicError: { status: 403 } })
    expect(new FieldValuesChangedError({ type: 'product', id: 'p1' })).toMatchObject({ record: { type: 'product', id: 'p1' }, publicError: { status: 409 } })
  })
  it('are known by their shape, also when the package is installed twice', () => {
    expect(isFieldValidationError({ name: 'FieldValidationError', field: 'k', detail: 'd' })).toBe(true)
    expect(isFieldValidationError(new Error('x'))).toBe(false)
    expect(isFieldAuthorizationError(new FieldAuthorizationError('u', 'a'))).toBe(true)
    expect(isFieldValuesChangedError(new FieldValuesChangedError({ type: 'a', id: 'b' }))).toBe(true)
  })
})
