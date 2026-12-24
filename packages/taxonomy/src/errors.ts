/** Another term has this slug at the same place. */
export class TermConflictError extends Error {
  get publicError() { return { code: 'TERM_ADDRESS_TAKEN', status: 409 } }
  override readonly name = 'TermConflictError'
  constructor(readonly taxonomy: string, readonly slug: string, readonly parentId: string | null) {
    super(`term slug conflict: taxonomy=${taxonomy} slug=${slug} parentId=${parentId ?? 'root'}`)
  }
}

/** The term would be below itself. */
export class TermCycleError extends Error {
  get publicError() { return { code: 'TERM_INVALID', status: 422 } }
  override readonly name = 'TermCycleError'
  constructor(readonly termId: string, readonly newParentId: string) {
    super(`term would be below itself: term=${termId} newParent=${newParentId}`)
  }
}

export class TermHasChildrenError extends Error {
  get publicError() { return { code: 'TERM_HAS_CHILDREN', status: 409 } }
  override readonly name = 'TermHasChildrenError'
  constructor(readonly termId: string) {
    super(`term has children: id=${termId}`)
  }
}

export class TermNotFoundError extends Error {
  get publicError() { return { code: 'TERM_NOT_FOUND', status: 404 } }
  override readonly name = 'TermNotFoundError'
  constructor(readonly termId: string) {
    super(`term not found: id=${termId}`)
  }
}

export class TermValidationError extends Error {
  get publicError() { return { code: 'TERM_INVALID', status: 422 } }
  override readonly name = 'TermValidationError'
  constructor(readonly field: string, readonly detail: string) {
    super(`term invalid: ${field} ${detail}`)
  }
}
