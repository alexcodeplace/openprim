// Runs inside workerd (vitest.cloudflare.config.ts), whose Request and Headers have rules of their own.
import { expect, it } from 'vitest'
import { presignR2Put } from './presign-s3compat.js'
import { createR2Storage, type R2StorageBucket } from './storage-r2.js'

const presign = { endpoint: 'https://uploads.example.com', accessKeyId: 'test-access-key', secretAccessKey: 'test-secret-key' }
const signedNames = (url: string) => new URL(url).searchParams.get('X-Amz-SignedHeaders')

it('signs the size and the empty key in the Workers runtime', async () => {
  const options = { contentLength: 1024, createOnly: true }
  const direct = await presignR2Put(presign, 'users/u1/avatar.png', 'image/png', 900, options)
  const storage = createR2Storage({ bucket: {} as R2StorageBucket, presign })
  const adapter = await storage.presignPut('users/u1/avatar.png', { expiresIn: 900, contentType: 'image/png', ...options })
  for (const { url, headers } of [direct, adapter]) {
    expect(signedNames(url)).toBe('content-length;content-type;host;if-none-match')
    expect(headers).toEqual({ 'content-type': 'image/png', 'if-none-match': '*' })
  }
  expect(signedNames((await presignR2Put(presign, 'a.png', 'image/png', 900)).url)).toBe('content-type;host')
})
