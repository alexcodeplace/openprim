import { fromBase64, hmacSign, toBase64 } from '@openprim/util/crypto'

const PREFIX = 'whsec_'

/** The secret of one webhook, in the form that the libraries of Standard Webhooks take. Each version is another one. */
export async function webhookSecret(secret: string, id: string, version: number): Promise<string> {
  return PREFIX + toBase64(fromBase64(await hmacSign(`@openprim/webhooks:${id}:${version}`, secret)))
}

/** The headers of https://www.standardwebhooks.com that prove who sent a body, and when. */
export async function signedHeaders(secret: string, id: string, at: Date, body: string): Promise<Record<string, string>> {
  const timestamp = String(Math.floor(at.getTime() / 1000))
  const key = await crypto.subtle.importKey('raw', fromBase64(secret.slice(PREFIX.length)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${timestamp}.${body}`))
  return { 'webhook-id': id, 'webhook-timestamp': timestamp, 'webhook-signature': `v1,${toBase64(signature)}` }
}
