import type { R2Bucket as ImportedR2Bucket, R2MultipartUpload } from '@cloudflare/workers-types'
import { createR2MultipartStorage } from '../src/multipart-r2'
import { createR2Storage } from '../src/storage-r2'

// The real Club consumer includes both DOM and global Worker declarations.
// A provider port must also accept explicitly imported SDK declarations.
declare const globalBinding: R2Bucket
declare const importedBinding: ImportedR2Bucket
createR2MultipartStorage({ bucket: globalBinding })
createR2Storage({ bucket: globalBinding })
createR2MultipartStorage({ bucket: importedBinding })

declare const incompleteBinding: {
  createMultipartUpload(key: string): Promise<Omit<R2MultipartUpload, 'abort'>>
  resumeMultipartUpload(key: string, uploadId: string): Omit<R2MultipartUpload, 'abort'>
}
// @ts-expect-error The native completion/abort boundary must remain required.
createR2MultipartStorage({ bucket: incompleteBinding })
