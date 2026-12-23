import { AwsV4Signer } from 'aws4fetch'

interface Stored { bytes: Uint8Array; headers: Record<string, string> }

export const KEYS = { accessKeyId: 'fake-id', secretAccessKey: 'fake-secret', region: 'eu-central-1' }
export const ENDPOINT = 'https://s3.example.com'

const escapeXml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;').replaceAll('\r', '&#13;')
const refuse = (status: number, code: string) => new Response(`<?xml version="1.0"?><Error><Code>${code}</Code></Error>`, { status })

/** Works out the signature again from what arrived. A header that was changed, added to the list or left out does not pass. */
async function isSigned(request: Request, size: number): Promise<boolean> {
  const url = new URL(request.url)
  const query = url.searchParams
  const signQuery = query.has('X-Amz-Signature')
  const authorization = request.headers.get('authorization') ?? ''
  const given = signQuery ? query.get('X-Amz-Signature') : /Signature=(\w+)$/.exec(authorization)?.[1]
  const names = (signQuery ? query.get('X-Amz-SignedHeaders') : /SignedHeaders=([^,]+)/.exec(authorization)?.[1])?.split(';') ?? []
  const datetime = signQuery ? query.get('X-Amz-Date') : request.headers.get('x-amz-date')
  if (!given || !datetime) return false
  for (const name of ['X-Amz-Signature', 'X-Amz-Date', 'X-Amz-SignedHeaders', 'X-Amz-Algorithm', 'X-Amz-Credential']) query.delete(name)
  const headers: Record<string, string> = {}
  for (const name of names) if (name !== 'host') headers[name] = name === 'content-length' ? String(size) : request.headers.get(name) ?? ''
  const signer = new AwsV4Signer({ ...KEYS, url: url.href, method: request.method, headers, service: 's3', datetime, signQuery, allHeaders: true })
  return await signer.signature() === given
}

/** Answers like S3, for `vi.stubGlobal('fetch', …)`. Every bucket is there and empty, but `missing-bucket` is not. */
export function fakeS3() {
  const buckets = new Map<string, Map<string, Stored>>()
  /** Every request, in order. */
  const requests: Request[] = []

  async function fetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const request = new Request(input, init)
    requests.push(request.clone())
    const url = new URL(request.url)
    const [, bucket = '', ...rest] = decodeURIComponent(url.pathname).split('/')
    const key = rest.join('/')
    const body = new Uint8Array(await request.arrayBuffer())
    if (!await isSigned(request, body.length)) return refuse(403, 'SignatureDoesNotMatch')
    if (bucket === 'missing-bucket') return refuse(404, 'NoSuchBucket')
    const files = buckets.get(bucket) ?? new Map<string, Stored>()
    buckets.set(bucket, files)

    if (!key) {
      const prefix = url.searchParams.get('prefix') ?? '', limit = Number(url.searchParams.get('max-keys')), start = Number(url.searchParams.get('continuation-token') ?? 0)
      const found = [...files].filter(([name]) => name.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1))
      const more = start + limit < found.length
      return new Response(`<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>${bucket}</Name><IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${start + limit}</NextContinuationToken>` : ''}${
  found.slice(start, start + limit).map(([name, { bytes }]) => `<Contents><Key>${escapeXml(name)}</Key><LastModified>2026-12-24T00:00:00.000Z</LastModified><ETag>&quot;e${bytes.length}&quot;</ETag><Size>${bytes.length}</Size></Contents>`).join('')
}</ListBucketResult>`)
    }

    const stored = files.get(key)
    if (request.method === 'DELETE') {
      files.delete(key)
      return new Response(null, { status: 204 })
    }
    if (request.method === 'PUT') {
      if (request.headers.get('if-none-match') === '*' && stored) return refuse(412, 'PreconditionFailed')
      const source = request.headers.get('x-amz-copy-source')
      const from = source === null ? undefined : files.get(decodeURIComponent(source).slice(bucket.length + 2))
      if (source !== null && !from) return refuse(404, 'NoSuchKey')
      const own = source === null || request.headers.get('x-amz-metadata-directive') === 'REPLACE'
      const headers: Record<string, string> = {}
      if (own) request.headers.forEach((value, name) => { if (/^(content-type|cache-control|x-amz-meta-.*)$/.test(name)) headers[name] = value })
      const bytes = from?.bytes ?? body
      files.set(key, { bytes, headers: own ? headers : from!.headers })
      return new Response(from ? '<CopyObjectResult><ETag>"x"</ETag></CopyObjectResult>' : null, { headers: { etag: `"e${bytes.length}"` } })
    }
    if (!stored) return request.method === 'HEAD' ? new Response(null, { status: 404 }) : refuse(404, 'NoSuchKey')
    const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get('range') ?? '')
    if (range && Number(range[1]) >= stored.bytes.length) return refuse(416, 'InvalidRange')
    const part = range ? stored.bytes.slice(Number(range[1]), Number(range[2]) + 1) : stored.bytes.slice()
    return new Response(request.method === 'HEAD' ? null : part, {
      status: range ? 206 : 200,
      headers: { ...stored.headers, etag: `"e${stored.bytes.length}"`, 'content-length': String(part.length), 'last-modified': 'Thu, 24 Dec 2026 00:00:00 GMT' },
    })
  }

  return { fetch, buckets, requests }
}
