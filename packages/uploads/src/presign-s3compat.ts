import { AwsClient } from 'aws4fetch'

export interface PresignR2Creds {
  endpoint: string
  accessKeyId: string
  secretAccessKey: string
  region?: string
}

export interface PresignedR2Put {
  url: string
  method: 'PUT'
  headers: Record<string, string>
}

export interface PresignR2PutOptions {
  /** The exact size of the file in bytes. The bucket refuses a body of any other size, because the size is signed. */
  contentLength?: number
  /**
   * Lets the URL fill an empty key only, so nobody can use it a second time to replace a file that is there. The client has to
   * send the returned `if-none-match` header, and for a browser the CORS rules of the bucket have to allow it.
   */
  createOnly?: boolean
}

export class InvalidPresignKeyError extends Error {
  get publicError() { return { code: 'UPLOAD_INVALID_KEY', status: 400 } }
  readonly name = 'InvalidPresignKeyError'

  constructor(key: string) {
    super(`Presign key must be one exact object key, not a prefix or wildcard: ${key}`)
  }
}

/** The runtime did not let a header be signed that the URL has to hold on to. No URL was made. */
export class PresignHeaderError extends Error {
  readonly name = 'PresignHeaderError'

  constructor(readonly header: string) {
    super(`The upload URL can not be bound to ${header}, because this runtime left it out of the signature`)
  }
}

function assertExactKey(key: string): void {
  if (!key || key.includes('*') || key.includes('?') || key.endsWith('/')) {
    throw new InvalidPresignKeyError(key)
  }
  // A URL drops these segments, so the signed address would point at another object or bucket.
  if (key.split('/').some((segment) => segment === '.' || segment === '..')) {
    throw new InvalidPresignKeyError(key)
  }
}

function joinEndpoint(endpoint: string, key: string): string {
  const base = endpoint.endsWith('/') ? endpoint.slice(0, -1) : endpoint
  const encodedKey = key
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  return `${base}/${encodedKey}`
}

/**
 * Mint a browser-direct PUT URL for one exact R2 object key.
 *
 * Authz floor: single exact key (never prefix/wildcard), PUT-only, required bounded
 * `expiresIn`, Content-Type bound in `X-Amz-SignedHeaders`, and the size too with `contentLength`.
 *
 * **Direct-PUT bypass contract (two control points):**
 * - **Pre-issue:** host MUST call `checkStorageQuota` with the size it passes as `contentLength` — bytes hit R2 on PUT.
 * - **Post-upload:** host MUST copy the object to a key that no URL was made for, and check the copy: first bytes →
 *   `detectMimeFromMagicBytes` + size. The URL works until it expires, so the uploaded object can still change.
 *   Content-Type binding pins the declared type only — NOT spoof-protection.
 */
export async function presignR2Put(
  creds: PresignR2Creds,
  key: string,
  contentType: string,
  expiresIn: number,
  { contentLength, createOnly = false }: PresignR2PutOptions = {},
): Promise<PresignedR2Put> {
  assertExactKey(key)
  if (!Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new RangeError('expiresIn must be a positive finite number of seconds')
  }
  if (contentLength !== undefined && (!Number.isSafeInteger(contentLength) || contentLength < 0)) {
    throw new RangeError('contentLength must be a whole number of bytes')
  }

  const client = new AwsClient({
    accessKeyId: creds.accessKeyId,
    secretAccessKey: creds.secretAccessKey,
    region: creds.region ?? 'auto',
    service: 's3',
  })

  const objectUrl = `${joinEndpoint(creds.endpoint, key)}?X-Amz-Expires=${expiresIn}`
  const bound: Record<string, string> = {
    'content-type': contentType,
    ...(contentLength === undefined ? {} : { 'content-length': String(contentLength) }),
    ...(createOnly ? { 'if-none-match': '*' } : {}),
  }
  // Not as a Request: some runtimes drop content-length from one, and then it would not be signed.
  const signed = await client.sign(objectUrl, { method: 'PUT', headers: bound, aws: { signQuery: true, allHeaders: true } })
  const names = new URL(signed.url).searchParams.get('X-Amz-SignedHeaders')?.split(';') ?? []
  for (const header of Object.keys(bound)) if (!names.includes(header)) throw new PresignHeaderError(header)

  const headers: Record<string, string> = {}
  signed.headers.forEach((value, name) => {
    // The browser sets the size from the body and refuses a script that does it.
    if (name.toLowerCase() !== 'content-length') headers[name.toLowerCase()] = value
  })

  return {
    url: signed.url,
    method: 'PUT',
    headers,
  }
}
