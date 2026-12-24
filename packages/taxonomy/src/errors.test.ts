import { publicError } from '@openprim/util/errors'
import { expect, it } from 'vitest'
import { TermConflictError, TermCycleError, TermHasChildrenError, TermNotFoundError, TermValidationError } from './errors.js'

it.each([
  [new TermConflictError('category', 'music', null), 'TERM_ADDRESS_TAKEN', 409],
  [new TermCycleError('a', 'b'), 'TERM_INVALID', 422],
  [new TermValidationError('slug', 'must be a text'), 'TERM_INVALID', 422],
  [new TermHasChildrenError('a'), 'TERM_HAS_CHILDREN', 409],
  [new TermNotFoundError('a'), 'TERM_NOT_FOUND', 404],
])('%s has a code and a status for the visitor', (error, code, status) => {
  expect(publicError(error)).toMatchObject({ code, status })
})
