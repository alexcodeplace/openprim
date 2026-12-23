import { StorageError, type ObjectStorageAdapter, type StorageBody, type StorageObjectHead } from './storage.js'

interface BlobInfo {
  pathname: string
  etag: string
  uploadedAt: Date
  size?: number | null
  contentType?: string | null
}

/** The part of `@vercel/blob` that is used here. Pass the package itself: `import * as blob from '@vercel/blob'`. */
export interface VercelBlobSdk {
  put(pathname: string, body: Blob | ReadableStream<Uint8Array>, options: {
    access: 'private'
    addRandomSuffix: false
    allowOverwrite: true
    contentType: string
    cacheControlMaxAge?: number
    token?: string
  }): Promise<{ etag: string }>
  get(pathname: string, options: { access: 'private'; useCache: false; headers: Record<string, string>; token?: string }): Promise<{ stream: ReadableStream<Uint8Array> | null; blob: BlobInfo } | null>
  head(pathname: string, options: { token?: string }): Promise<BlobInfo>
  del(pathname: string, options: { token?: string }): Promise<void>
  list(options: { prefix?: string; cursor?: string; limit?: number; token?: string }): Promise<{ blobs: BlobInfo[]; cursor?: string; hasMore: boolean }>
  BlobNotFoundError: abstract new (...args: never[]) => Error
}

export interface VercelBlobOptions {
  /** The token of the store. Without it the package looks for `BLOB_READ_WRITE_TOKEN`. */
  token?: string
}

function headOf({ pathname, size, etag, uploadedAt, contentType }: BlobInfo): StorageObjectHead {
  if (typeof size !== 'number') throw new StorageError('backend', 'Vercel Blob left out the size of a file')
  return { key: pathname, size, etag, uploadedAt: uploadedAt.getTime(), ...(contentType ? { contentType } : {}) }
}

/** Keeps files in a private store of Vercel Blob. */
export function vercelBlob(sdk: VercelBlobSdk, { token }: VercelBlobOptions = {}): ObjectStorageAdapter {
  const auth = token === undefined ? {} : { token }

  /** The answer, or null when the file is not there. */
  async function ask<T>(what: string, call: () => Promise<T>): Promise<T | null> {
    try {
      return await call()
    } catch (error) {
      if (error instanceof sdk.BlobNotFoundError) return null
      throw new StorageError('backend', `Vercel Blob refused to ${what} a file: ${error instanceof Error ? error.message : 'no reason given'}`)
    }
  }

  /** `get` puts the key into an address as it is, so only a key that an address leaves alone names the same file in every call. */
  function assertKey(key: string): void {
    const path = `/${key}`
    let same = false
    try { same = decodeURIComponent(new URL(`https://blob${path}`).pathname) === path } catch { /* a percent sign of its own */ }
    if (!key || !same || path.includes('//')) {
      throw new StorageError('invalid_key', `Vercel Blob can not keep a file under this key: ${key}`)
    }
  }

  function counted(body: StorageBody): { data: Blob | ReadableStream<Uint8Array>; size: () => number } {
    if (body instanceof Blob || body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
      const data = body instanceof Blob ? body : new Blob([body as BlobPart])
      return { data, size: () => data.size }
    }
    let size = 0
    const count = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength
        controller.enqueue(chunk)
      },
    })
    return { data: (body as ReadableStream<Uint8Array>).pipeThrough(count), size: () => size }
  }

  return {
    async put(key, body, { contentType = 'application/octet-stream', cacheControl, customMetadata } = {}) {
      assertKey(key)
      if (Object.keys(customMetadata ?? {}).length > 0) throw new StorageError('backend', 'Vercel Blob keeps no metadata of your own')
      const seconds = /\bmax-age=(\d+)/.exec(cacheControl ?? '')?.[1]
      const { data, size } = counted(body)
      const written = await ask('save', () => sdk.put(key, data, {
        ...auth, access: 'private', addRandomSuffix: false, allowOverwrite: true, contentType,
        // Vercel takes no less than a minute.
        ...(seconds === undefined ? {} : { cacheControlMaxAge: Math.max(60, Number(seconds)) }),
      }))
      if (!written) throw new StorageError('backend', 'Vercel Blob did not save a file')
      return { key, size: size(), etag: written.etag }
    },

    async get(key) {
      assertKey(key)
      // An answer that is compressed on the way does not say how long the file is.
      const found = await ask('read', () => sdk.get(key, { ...auth, access: 'private', useCache: false, headers: { 'accept-encoding': 'identity' } }))
      return found?.stream ? { ...headOf(found.blob), body: found.stream } : null
    },

    async head(key) {
      assertKey(key)
      const found = await ask('look up', () => sdk.head(key, auth))
      return found && headOf(found)
    },

    async delete(key) {
      assertKey(key)
      await ask('delete', () => sdk.del(key, auth))
    },

    async list({ prefix, cursor, limit = 1000 } = {}) {
      const page = await ask('list', () => sdk.list({ ...auth, prefix, cursor, limit: Math.min(Math.max(Math.trunc(limit) || 1, 1), 1000) }))
      if (!page) throw new StorageError('backend', 'Vercel Blob has no such store')
      return { objects: page.blobs.map(headOf), cursor: page.hasMore ? page.cursor : undefined }
    },
  }
}

export { StorageError }
