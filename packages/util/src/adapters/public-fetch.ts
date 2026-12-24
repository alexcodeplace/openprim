import { lookup } from 'node:dns'
import { Agent as HttpAgent, request as requestHttp } from 'node:http'
import { Agent as HttpsAgent, request as requestHttps } from 'node:https'
import type { LookupFunction } from 'node:net'
import { Readable } from 'node:stream'
import { buffer } from 'node:stream/consumers'
import type { ReadableStream as WebStream } from 'node:stream/web'
import { isPublicHost, isPublicIp, NotPublicError } from '../public-address.js'

/** Runs while the connection opens. After a check that comes earlier, the name could lead to another address. */
const lookupPublic: LookupFunction = (host, options, done) => {
  lookup(host, { ...options, all: true }, (error, addresses) => {
    if (error) return done(error, '')
    const [first] = addresses
    if (!first || !addresses.every(({ address }) => isPublicIp(address))) return done(new NotPublicError(host), '')
    return options.all ? done(null, addresses) : done(null, first.address, first.family)
  })
}

/** Ends the stream with the reason of the signal, as `fetch` does. */
function follow(stream: { destroy(error: Error): unknown; once(event: 'close', then: () => void): unknown }, signal: AbortSignal | undefined): void {
  const stop = () => { stream.destroy(signal!.reason as Error) }
  signal?.addEventListener('abort', stop, { once: true })
  stream.once('close', () => signal?.removeEventListener('abort', stop))
  if (signal?.aborted) stop()
}

/** Answers that never have a body. */
const EMPTY = [204, 205, 304]

const send = (url: URL, { method, headers }: Request, body: Buffer | null, signal: AbortSignal | undefined) => new Promise<Response>((resolve, reject) => {
  // The length is the one of the body that is sent, whatever the caller said.
  for (const name of ['content-length', 'transfer-encoding']) headers.delete(name)
  if (body) headers.set('content-length', String(body.byteLength))
  // Nothing here unpacks an answer.
  if (!headers.has('accept-encoding')) headers.set('accept-encoding', 'identity')
  const isHttps = url.protocol === 'https:'
  const request = (isHttps ? requestHttps : requestHttp)(url, {
    method,
    headers: Object.fromEntries(headers),
    lookup: lookupPublic,
    // A connection of its own, and never one through a proxy, which would look the name up itself. With `false`, Node takes the class of the
    // global agent, and an app can have put one for a proxy there.
    agent: isHttps ? new HttpsAgent() : new HttpAgent(),
  }, (message) => {
    follow(message, signal)
    try {
      const status = message.statusCode!, answer = new Headers(), raw = message.rawHeaders
      for (let at = 0; at < raw.length; at += 2) answer.append(raw[at]!, raw[at + 1]!)
      const isEmpty = EMPTY.includes(status)
      const content = isEmpty ? null : Readable.toWeb(message) as unknown as ReadableStream<Uint8Array<ArrayBuffer>>
      resolve(new Response(content, { status, statusText: message.statusMessage, headers: answer }))
      // Nobody can read or cancel it, and a server could go on sending for ever.
      if (isEmpty) message.destroy()
    } catch (error) {
      // A status that does not exist, for example. Nothing else would catch it here, and the process would end.
      message.destroy()
      reject(error)
    }
  })
  follow(request, signal)
  request.on('error', reject)
  // After a 101 there is no answer and no error either.
  request.on('close', () => { reject(new Error('the connection closed without an answer')) })
  request.end(body ?? undefined)
})

/**
 * `fetch` for a server that stands in a network of its own: it connects to addresses on the public internet and to nothing else. Give it to
 * `outboundFetch({ fetch: publicFetch })`, which has deadlines and limits.
 *
 * It throws a `NotPublicError` when the host, or any address that its name leads to, is not public. A redirect is returned and not
 * followed, whatever `redirect` says. A body is read to its end before it is sent.
 */
export const publicFetch: typeof fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  // It reads the address, the headers and every kind of body as `fetch` does. A stream needs `duplex`.
  const asked = new Request(input, { ...init, duplex: 'half' } as RequestInit)
  const url = new URL(asked.url)
  // Node looks up names only, so this is the one check of an IP address.
  if (!isPublicHost(url.hostname)) throw new NotPublicError(url.hostname)
  const signal = (init?.signal === undefined && input instanceof Request ? input.signal : init?.signal) ?? undefined
  signal?.throwIfAborted()
  try {
    const body = asked.body && await buffer(Readable.fromWeb(asked.body as unknown as WebStream, { signal }))
    return await send(url, asked, body, signal)
  } catch (error) {
    throw signal?.aborted ? signal.reason : error
  }
}
