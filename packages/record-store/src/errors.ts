export class InvalidCursorError extends Error {
  get publicError() { return { code: 'INVALID_CURSOR', status: 400 } }
  override readonly name = 'InvalidCursorError'

  constructor() {
    super('INVALID_CURSOR')
  }
}
