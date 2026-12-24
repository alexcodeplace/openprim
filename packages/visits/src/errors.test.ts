import { publicError } from '@openprim/util/errors'
import { expect, it } from 'vitest'
import { isVisitsValidationError, VisitsValidationError } from './errors.js'

it('says which input was wrong, also to a visitor', () => {
  const error = new VisitsValidationError('days', 'has to be a whole number')
  expect(error.message).toBe('visits: days has to be a whole number')
  expect(publicError(error)).toEqual({ code: 'VISITS_VALIDATION', status: 422, fields: [{ field: 'days', code: 'VISITS_VALIDATION' }] })
})

it('is known by its tag, also from another copy of the package', () => {
  expect(isVisitsValidationError(new VisitsValidationError('days', 'is wrong'))).toBe(true)
  expect(isVisitsValidationError({ _tag: 'VisitsValidationError', field: 'days', detail: 'is wrong' })).toBe(true)
  for (const other of [new Error('days'), { _tag: 'VisitsValidationError' }, null, 'days']) expect(isVisitsValidationError(other)).toBe(false)
})
