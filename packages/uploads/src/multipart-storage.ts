import type { PutOptions, PutResult, StorageBody } from './storage'

/** What a visitor may know. The other codes stay inside. */
const PUBLIC_MULTIPART_STORAGE: Partial<Record<string, { code: string; status: number }>> = {
  invalid_reference: { code: 'UPLOAD_INVALID_REFERENCE', status: 400 },
  invalid_part: { code: 'UPLOAD_INVALID_PART', status: 400 },
  invalid_completion: { code: 'UPLOAD_INVALID_COMPLETION', status: 400 },
  capacity_exceeded: { code: 'UPLOAD_CAPACITY_EXCEEDED', status: 413 },
}

/** Durable host-owned reference, not proof that an upload still exists. */
export interface MultipartUploadReference {
  readonly key: string
  readonly uploadId: string
}

/** Preserve the provider's opaque receipt exactly for completion. */
export interface MultipartUploadedPart {
  readonly partNumber: number
  readonly etag: string
}

/** Optional storage capability. Host owns authentication, reservations, actual
 * byte limits, part-size policy, expiry, recovery and adoption into its schema.
 * Calls are not retried implicitly, and failed completion never implies abort.
 */
export interface MultipartStorageAdapter {
  create(key: string, options?: PutOptions): Promise<MultipartUploadReference>
  uploadPart(reference: MultipartUploadReference, partNumber: number, body: StorageBody): Promise<MultipartUploadedPart>
  complete(reference: MultipartUploadReference, parts: readonly MultipartUploadedPart[]): Promise<PutResult>
  abort(reference: MultipartUploadReference): Promise<void>
}

export type MultipartStorageOperation = 'create' | 'uploadPart' | 'complete' | 'abort'
export type MultipartStorageErrorCode = 'invalid_reference' | 'invalid_part' | 'invalid_completion' | 'capacity_exceeded' | 'backend'

export interface MultipartStorageErrorShape {
  readonly isMultipartStorageError: true
  readonly code: MultipartStorageErrorCode
  readonly operation: MultipartStorageOperation
  readonly message: string
}

export class MultipartStorageError extends Error implements MultipartStorageErrorShape {
  get publicError() { return PUBLIC_MULTIPART_STORAGE[this.code] }
  readonly isMultipartStorageError = true as const
  constructor(
    readonly code: MultipartStorageErrorCode,
    readonly operation: MultipartStorageOperation,
    message: string,
  ) {
    super(message)
    this.name = 'MultipartStorageError'
  }
}

/** Structural across duplicated package copies; never use instanceof at a seam. */
export function isMultipartStorageError(value: unknown): value is MultipartStorageErrorShape {
  if (typeof value !== 'object' || value === null) return false
  const error = value as Partial<MultipartStorageErrorShape>
  return error.isMultipartStorageError === true && typeof error.message === 'string'
    && ['invalid_reference', 'invalid_part', 'invalid_completion', 'capacity_exceeded', 'backend'].includes(error.code ?? '')
    && ['create', 'uploadPart', 'complete', 'abort'].includes(error.operation ?? '')
}
