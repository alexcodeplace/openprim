import type { R2Bucket as ImportedR2Bucket, R2MultipartUpload } from '@cloudflare/workers-types'
import { r2Multipart } from '../src/multipart-r2'
import { r2 } from '../src/storage-r2'

// The real Club consumer includes both DOM and global Worker declarations.
// A provider port must also accept explicitly imported SDK declarations.
declare const globalBinding: R2Bucket
declare const importedBinding: ImportedR2Bucket
r2Multipart(globalBinding)
r2(globalBinding)
r2Multipart(importedBinding)

declare const incompleteBinding: {
  createMultipartUpload(key: string): Promise<Omit<R2MultipartUpload, 'abort'>>
  resumeMultipartUpload(key: string, uploadId: string): Omit<R2MultipartUpload, 'abort'>
}
// @ts-expect-error The native completion/abort boundary must remain required.
r2Multipart(incompleteBinding)
