export class FieldValidationError extends Error {
  get publicError() { return { code: 'FIELD_VALIDATION', status: 422 } }
  override readonly name = 'FieldValidationError'
  constructor(readonly field: string, readonly detail: string) { super(`field invalid: ${field} — ${detail}`) }
}
export class FieldAuthorizationError extends Error {
  get publicError() { return { code: 'FIELD_FORBIDDEN', status: 403 } }
  override readonly name = 'FieldAuthorizationError'
  constructor(readonly actorId: string, readonly action: string) { super(`actor ${actorId} cannot ${action}`) }
}
/** Somebody else saved values of this record in the meantime, or an import with values for it is not finished. */
export class FieldValuesChangedError extends Error {
  get publicError() { return { code: 'FIELD_VALUES_CHANGED', status: 409 } }
  override readonly name = 'FieldValuesChangedError'
  constructor(readonly record: { readonly type: string; readonly id: string }) { super(`the values of ${record.type} ${record.id} changed`) }
}

const hasName = (e: unknown, n: string): e is { name: string } =>
  typeof e === 'object' && e !== null && (e as { name?: unknown }).name === n
export const isFieldValidationError = (e: unknown): e is FieldValidationError =>
  hasName(e, 'FieldValidationError') && 'field' in (e as object) && 'detail' in (e as object)
export const isFieldAuthorizationError = (e: unknown): e is FieldAuthorizationError =>
  hasName(e, 'FieldAuthorizationError') && 'actorId' in (e as object)
export const isFieldValuesChangedError = (e: unknown): e is FieldValuesChangedError =>
  hasName(e, 'FieldValuesChangedError') && 'record' in (e as object)
