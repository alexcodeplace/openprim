/** Something that you gave to this package can't be used. `field` says what. */
export class VisitsValidationError extends Error {
  get publicError() { return { code: 'VISITS_VALIDATION', status: 422 } }
  readonly _tag = 'VisitsValidationError' as const
  override readonly name = 'VisitsValidationError'
  constructor(readonly field: string, readonly detail: string) {
    super(`visits: ${field} ${detail}`)
  }
}

export const isVisitsValidationError = (error: unknown): error is VisitsValidationError =>
  typeof error === 'object' && error !== null && (error as { _tag?: unknown })._tag === 'VisitsValidationError' && 'field' in error && 'detail' in error
