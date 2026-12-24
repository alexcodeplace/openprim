import { defineConfig } from 'tsdown'
import { tsdownBase } from '@tooling/tsdown-config'

export default defineConfig(
  tsdownBase({
    entry: [
      'src/index.ts',
      'src/magic-bytes.ts',
      'src/image-dimensions.ts',
      'src/size-limit.ts',
      'src/quota.ts',
      'src/presign-s3compat.ts',
      'src/r2-binding.ts',
      'src/storage.ts',
      'src/storage-memory.ts',
      'src/storage-r2.ts',
      'src/storage-postgres.ts',
      'src/s3.ts',
      'src/folder.ts',
      'src/vercel-blob.ts',
      'src/multipart-storage.ts',
      'src/multipart-r2.ts',
      'src/multipart-memory.ts',
    ],
    // The build copies the Querier type, createInTurn and the transaction error check out of @openprim/db, and the signing out of @openprim/util.
    // Both are dev dependencies, so installing uploads does not install them.
    neverBundle: ['aws4fetch', 'drizzle-orm'],
  }),
)
