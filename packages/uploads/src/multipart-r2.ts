import type { R2MultipartUpload } from '@cloudflare/workers-types'
import type { PutOptions, PutResult, StorageBody } from './storage'
import { keyFor, referenceFor, validNumber, validPart } from './multipart-validation'
import {
  MultipartStorageError,
  type MultipartStorageAdapter,
  type MultipartStorageOperation,
  type MultipartUploadReference,
  type MultipartUploadedPart,
} from './multipart-storage'

/** Structural native R2 surface; the neutral multipart port imports no SDK. */
export interface R2MultipartHandle<Body = StorageBody> extends MultipartUploadReference {
  uploadPart(partNumber: number, body: Body): Promise<MultipartUploadedPart>
  complete(parts: MultipartUploadedPart[]): Promise<PutResult>
  abort(): Promise<void>
}

export interface R2MultipartBucket<Body = StorageBody> {
  createMultipartUpload(key: string, options?: {
    httpMetadata?: { contentType?: string; cacheControl?: string }
    customMetadata?: Record<string, string>
  }): Promise<R2MultipartHandle<Body>>
  resumeMultipartUpload(key: string, uploadId: string): R2MultipartHandle<Body>
}

async function invoke<T>(operation: MultipartStorageOperation, action: () => T | Promise<T>): Promise<T> {
  try { return await action() }
  catch {
    // A native error may include sensitive key/provider context. Do not leak it
    // or infer whether an uncertain external operation committed.
    throw new MultipartStorageError('backend', operation, `Multipart ${operation} did not return an acknowledgement`)
  }
}

function badResult(operation: MultipartStorageOperation): never {
  throw new MultipartStorageError('backend', operation, `Multipart ${operation} returned inconsistent metadata`)
}

/** Native-first, no object buffering, retries, hidden reads or automatic cleanup. */
type SdkBody = Parameters<R2MultipartUpload['uploadPart']>[1]

export function r2Multipart(bucket: R2MultipartBucket | R2MultipartBucket<SdkBody>): MultipartStorageAdapter {
  if (!bucket || typeof bucket.createMultipartUpload !== 'function' || typeof bucket.resumeMultipartUpload !== 'function') {
    throw new MultipartStorageError('invalid_reference', 'create', 'Native multipart storage binding is required')
  }

  function resume(reference: MultipartUploadReference, operation: MultipartStorageOperation): R2MultipartHandle | R2MultipartHandle<SdkBody> {
    const handle = bucket.resumeMultipartUpload(reference.key, reference.uploadId)
    if (!handle || handle.key !== reference.key || handle.uploadId !== reference.uploadId) return badResult(operation)
    return handle
  }

  return {
    async create(key, opts?: PutOptions) {
      const exactKey = keyFor(key, 'create')
      const nativeOptions = opts ? {
        httpMetadata: { contentType: opts.contentType, cacheControl: opts.cacheControl },
        customMetadata: opts.customMetadata ? { ...opts.customMetadata } : undefined,
      } : undefined
      const created = await invoke<R2MultipartHandle | R2MultipartHandle<SdkBody>>('create', () => bucket.createMultipartUpload(exactKey, nativeOptions))
      if (!created || created.key !== exactKey || typeof created.uploadId !== 'string' || !created.uploadId.trim()) return badResult('create')
      return { key: created.key, uploadId: created.uploadId }
    },
    async uploadPart(ref, partNumber, body) {
      const reference = referenceFor(ref, 'uploadPart')
      if (!validNumber(partNumber)) throw new MultipartStorageError('invalid_part', 'uploadPart', 'Multipart part number must be an integer between 1 and 10000')
      // DOM/global Worker and imported SDK bindings describe the same native
      // objects with incompatible declaration overloads. Accept both binding
      // surfaces explicitly and bridge their intersection only here; no consumer
      // cast, buffering, conversion or changed stream identity is required.
      const part = await invoke('uploadPart', () => resume(reference, 'uploadPart').uploadPart(partNumber, body as StorageBody & SdkBody))
      if (!validPart(part) || part.partNumber !== partNumber) return badResult('uploadPart')
      return { partNumber: part.partNumber, etag: part.etag }
    },
    async complete(ref, parts) {
      const reference = referenceFor(ref, 'complete')
      if (!Array.isArray(parts) || !parts.length || parts.length > 10_000) {
        throw new MultipartStorageError('invalid_completion', 'complete', 'Multipart completion requires a bounded nonempty part list')
      }
      let previous = 0
      const exactParts: MultipartUploadedPart[] = []
      for (const part of parts) {
        if (!validPart(part) || part.partNumber <= previous) {
          throw new MultipartStorageError('invalid_completion', 'complete', 'Multipart completion requires unique increasing part numbers and exact receipts')
        }
        previous = part.partNumber
        exactParts.push({ partNumber: part.partNumber, etag: part.etag })
      }
      const object = await invoke('complete', () => resume(reference, 'complete').complete(exactParts))
      if (typeof object !== 'object' || object === null || Array.isArray(object) || object.key !== reference.key || !Number.isSafeInteger(object.size) || object.size < 0 || typeof object.etag !== 'string' || !object.etag.trim()) return badResult('complete')
      if ('version' in object && (typeof object.version !== 'string' || object.version.length === 0)) return badResult('complete')
      return { key: object.key, size: object.size, etag: object.etag, ...(object.version === undefined ? {} : { version: object.version }) }
    },
    async abort(ref) {
      const reference = referenceFor(ref, 'abort')
      await invoke('abort', () => resume(reference, 'abort').abort())
    },
  }
}
