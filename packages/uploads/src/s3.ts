import { AwsClient } from 'aws4fetch'
import { takeBytes } from './bytes.js'
import { presignR2Put } from './presign-s3compat.js'
import { childText, readXml, type XmlElement } from './s3/xml.js'
import {
  StorageError,
  assertExactStorageKey,
  assertPresignExpiry,
  assertPresignLength,
  assertStorageRange,
  type PutOptions,
  type StorageAdapter,
  type StorageBody,
  type StorageObjectHead,
} from './storage.js'

export interface S3Options {
  /** The address without the bucket, such as `https://s3.eu-central-1.amazonaws.com`. */
  endpoint: string
  /** `auto` for R2. For MinIO, `us-east-1` unless you changed it. */
  region: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
  /**
   * S3 has to know the size of a file first, so `put` reads a stream into memory, up to this many bytes. 64 MiB unless you say
   * otherwise. Bytes and a `Blob` know their size and have no limit here.
   */
  maxStreamBytes?: number
}

/** Every call of the port, also the optional ones. */
export type S3Storage = Required<StorageAdapter>

const MiB = 1024 * 1024
const PATIENCE_MS = 20_000
const COPY_PATIENCE_MS = 300_000
const MAX_LIST_BYTES = 16 * MiB
const MAX_ANSWER_BYTES = 64 * 1024
const META = 'x-amz-meta-'

function originOf(endpoint: string): string {
  let url: URL | undefined
  try { url = new URL(endpoint) } catch { /* the error below says what is needed */ }
  const near = url !== undefined && (url.hostname === '127.0.0.1' || url.hostname === '[::1]' || !/[.:]/.test(url.hostname))
  if (!url || !(url.protocol === 'https:' || (url.protocol === 'http:' && near)) || url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new TypeError(
      'endpoint has to be an https address without a path, such as https://s3.eu-central-1.amazonaws.com. '
      + 'http works for localhost and for a name without a dot in your own network, such as http://minio:9000.',
    )
  }
  return url.origin
}

function encodeKey(key: string): string {
  // A URL drops these two, so the address would point at another file or bucket.
  if (key && !key.split('/').some((part) => part === '.' || part === '..')) {
    try { return key.split('/').map(encodeURIComponent).join('/') } catch { /* half of a character */ }
  }
  throw new StorageError('invalid_key', `S3 can not keep a file under this key: ${key}`)
}

function headersOf(options: PutOptions = {}): Record<string, string> {
  // Without a type of its own, a request takes the one of the Blob, and that comes from the browser.
  const headers: Record<string, string> = { 'content-type': options.contentType ?? 'application/octet-stream' }
  if (options.cacheControl) headers['cache-control'] = options.cacheControl
  for (const [name, value] of Object.entries(options.customMetadata ?? {})) {
    if (!/^[\w-]+$/.test(name) || !/^[\x20-\x7e]*$/.test(value)) {
      throw new StorageError('backend', `S3 keeps metadata in headers, so ${JSON.stringify(name)} and its value have to be plain ASCII`)
    }
    headers[META + name.toLowerCase()] = value
  }
  return headers
}

function plainEtag(etag: string | null | undefined): string {
  return (etag ?? '').replace(/^(?:W\/)?"(.*)"$/, '$1')
}

function headOf(key: string, headers: Headers): StorageObjectHead {
  const size = Number(headers.get('content-length') ?? Number.NaN)
  const etag = plainEtag(headers.get('etag'))
  if (!Number.isSafeInteger(size) || !etag) throw new StorageError('backend', 'S3 left out the size or the ETag of a file')
  const uploadedAt = Date.parse(headers.get('last-modified') ?? '')
  const customMetadata: Record<string, string> = {}
  headers.forEach((value, name) => { if (name.startsWith(META)) customMetadata[name.slice(META.length)] = value })
  return {
    key,
    size,
    etag,
    contentType: headers.get('content-type') ?? undefined,
    ...(Object.keys(customMetadata).length > 0 ? { customMetadata } : {}),
    ...(Number.isNaN(uploadedAt) ? {} : { uploadedAt }),
  }
}

function listedFile(element: XmlElement): StorageObjectHead {
  const key = childText(element, 'Key')
  const size = Number(childText(element, 'Size') || Number.NaN)
  if (!key || !Number.isSafeInteger(size)) throw new SyntaxError('A file without a key or a size')
  const uploadedAt = Date.parse(childText(element, 'LastModified') ?? '')
  return { key, size, etag: plainEtag(childText(element, 'ETag')), ...(Number.isNaN(uploadedAt) ? {} : { uploadedAt }) }
}

/**
 * Keeps files in a bucket of Amazon S3 or of anything that speaks the same language: Cloudflare R2, MinIO, Backblaze B2, Hetzner.
 *
 * Names in `customMetadata` come back in lower case. Nothing is tried twice by itself.
 */
export function s3(options: S3Options): S3Storage {
  const { region, bucket, accessKeyId, secretAccessKey, maxStreamBytes = 64 * MiB } = options
  if (!/^[A-Za-z0-9][\w.-]{1,61}[A-Za-z0-9]$/.test(bucket) || bucket.includes('..')) throw new TypeError('bucket has to be the name of a bucket, without a path')
  for (const name of ['region', 'accessKeyId', 'secretAccessKey'] as const) if (!options[name]) throw new TypeError(`${name} is missing`)
  const root = `${originOf(options.endpoint)}/${bucket}`
  const client = new AwsClient({ accessKeyId, secretAccessKey, region, service: 's3' })
  const urlOf = (key: string) => `${root}/${encodeKey(key)}`

  function failed(what: string, status: number, code: string): StorageError {
    return new StorageError('backend', `S3 answered ${status}${code && ` ${code}`} to ${what} in the bucket ${bucket}`)
  }

  /** The answer, or null when the file is not there. */
  async function ask(
    method: 'GET' | 'HEAD' | 'PUT' | 'DELETE',
    url: string,
    { headers, body, patience = PATIENCE_MS, alsoOk }: { headers?: Record<string, string>; body?: BodyInit; patience?: number; alsoOk?: number } = {},
  ): Promise<Response | null> {
    const request = await client.sign(url, { method, headers, body })
    // Not signed, because a proxy on the way may change it. Without it a store may compress the answer and leave out the size.
    request.headers.set('accept-encoding', 'identity')
    const control = new AbortController()
    // This limits the wait for an answer. The file itself may take as long as it needs.
    const timer = setTimeout(() => control.abort(), patience)
    let response: Response
    try {
      response = await fetch(request, { redirect: 'manual', signal: control.signal })
    } catch (error) {
      const code = (error as { cause?: { code?: unknown } } | null)?.cause?.code
      const reason = control.signal.aborted ? 'it took too long' : typeof code === 'string' ? code : 'no connection'
      throw new StorageError('backend', `S3 gave no answer to ${method} in the bucket ${bucket}: ${reason}`)
    } finally {
      clearTimeout(timer)
    }
    if (response.ok || response.status === alsoOk) return response
    const answer = response.body ? new TextDecoder().decode((await takeBytes(response.body, MAX_ANSWER_BYTES)).bytes) : ''
    const code = /<Code>([\w.-]{1,64})<\/Code>/.exec(answer)?.[1] ?? ''
    if (response.status === 404 && code !== 'NoSuchBucket') return null
    throw failed(method, response.status, code)
  }

  async function sized(body: StorageBody): Promise<{ data: BodyInit; size: number }> {
    if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return { data: body as BodyInit, size: body.byteLength }
    if (body instanceof Blob) return { data: body, size: body.size }
    const { bytes, more } = await takeBytes(body, maxStreamBytes)
    if (more) throw new StorageError('backend', `This stream has more than ${maxStreamBytes} bytes. Give a Blob, or raise maxStreamBytes.`)
    return { data: bytes as BodyInit, size: bytes.length }
  }

  return {
    async put(key, body, opts) {
      const url = urlOf(key)
      const headers = headersOf(opts)
      const { data, size } = await sized(body)
      // 100 KB a second is slow enough for any server.
      const response = await ask('PUT', url, { headers, body: data, patience: PATIENCE_MS + size / 100 })
      const etag = plainEtag(response?.headers.get('etag'))
      await response?.body?.cancel()
      if (!response || !etag) throw failed('PUT', response?.status ?? 404, '')
      return { key, size, etag }
    },

    async get(key) {
      const response = await ask('GET', urlOf(key))
      if (!response) return null
      try {
        return { ...headOf(key, response.headers), body: response.body ?? new Blob([]).stream() }
      } catch (error) {
        await response.body?.cancel()
        throw error
      }
    },

    async head(key) {
      const response = await ask('HEAD', urlOf(key))
      return response && headOf(key, response.headers)
    },

    async delete(key) {
      const response = await ask('DELETE', urlOf(key))
      await response?.body?.cancel()
    },

    async list({ prefix, cursor, limit = 1000 } = {}) {
      const query = new URLSearchParams({ 'list-type': '2', 'max-keys': String(Math.min(Math.max(Math.trunc(limit) || 1, 1), 1000)) })
      if (prefix) query.set('prefix', prefix)
      if (cursor) query.set('continuation-token', cursor)
      // S3 reads a plus as a plus.
      const response = await ask('GET', `${root}?${query.toString().replaceAll('+', '%20')}`)
      if (!response?.body) throw failed('GET', response?.status ?? 404, '')
      const { bytes, more } = await takeBytes(response.body, MAX_LIST_BYTES)
      try {
        const page = readXml(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
        const next = childText(page, 'IsTruncated') === 'true' ? childText(page, 'NextContinuationToken') ?? '' : undefined
        // The same page again would never end.
        if (more || page.name !== 'ListBucketResult' || next === '' || (next !== undefined && next === cursor)) throw new SyntaxError('Not a list')
        return { objects: page.children.filter(({ name }) => name === 'Contents').map(listedFile), cursor: next }
      } catch {
        throw new StorageError('backend', `S3 sent a list of the bucket ${bucket} that can not be read`)
      }
    },

    async readRange(key, offset, length) {
      assertStorageRange(offset, length)
      const response = await ask('GET', urlOf(key), { headers: { range: `bytes=${offset}-${offset + length - 1}` }, alsoOk: 416 })
      if (!response) return null
      if (response.status === 416 || !response.body) { // the range starts after the end of the file
        await response.body?.cancel()
        return new Uint8Array(0)
      }
      // A store that knows no ranges sends the file from its start.
      const skip = response.status === 206 ? 0 : offset
      return (await takeBytes(response.body, skip + length)).bytes.subarray(skip)
    },

    async copy(from, to, opts) {
      const response = await ask('PUT', urlOf(to), {
        headers: { ...headersOf(opts), 'x-amz-copy-source': `/${bucket}/${encodeKey(from)}`, 'x-amz-metadata-directive': 'REPLACE' },
        patience: COPY_PATIENCE_MS,
      })
      if (!response) return false
      // S3 may start with 200 while it copies, and report a failure only at the end of the answer.
      const answer = response.body ? new TextDecoder().decode((await takeBytes(response.body, MAX_ANSWER_BYTES)).bytes) : ''
      if (!/<(?:\w+:)?CopyObjectResult[\s>]/.test(answer)) throw failed('a copy', response.status, /<Code>([\w.-]{1,64})<\/Code>/.exec(answer)?.[1] ?? '')
      return true
    },

    async presignPut(key, { expiresIn, contentType = 'application/octet-stream', contentLength, createOnly }) {
      assertExactStorageKey(key)
      encodeKey(key)
      assertPresignExpiry(expiresIn)
      assertPresignLength(contentLength)
      const { url, headers } = await presignR2Put({ endpoint: root, region, accessKeyId, secretAccessKey }, key, contentType, expiresIn, { contentLength, createOnly })
      return { url, method: 'PUT', headers, expiresIn }
    },

    async presignGet(key, { expiresIn }) {
      assertExactStorageKey(key)
      assertPresignExpiry(expiresIn)
      const { url } = await client.sign(`${urlOf(key)}?X-Amz-Expires=${expiresIn}`, { method: 'GET', aws: { signQuery: true } })
      return { url, method: 'GET', headers: {}, expiresIn }
    },
  }
}

export { StorageError }
