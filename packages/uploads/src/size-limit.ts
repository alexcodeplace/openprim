export class SizeLimitExceededError extends Error {
  get publicError() { return { code: 'UPLOAD_TOO_LARGE', status: 413 } }
  readonly name = 'SizeLimitExceededError'

  constructor(bytes: number, limit: number) {
    super(`Upload size ${bytes} exceeds limit ${limit}`)
  }
}

/** Throws unless `bytes` is a size from 0 up to and including `limit`. */
export function assertSizeLimit(bytes: number, limit: number): void {
  if (!(bytes >= 0 && bytes <= limit)) {
    throw new SizeLimitExceededError(bytes, limit)
  }
}
