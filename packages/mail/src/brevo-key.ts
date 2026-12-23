const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/**
 * Brevo takes a UUID as its key, and one of version 4 to cancel an email. An app's own key, such as `receipt-1042`, becomes
 * one: the same key gives the same UUID, so a second try is recognized.
 */
export async function brevoKey(key: string): Promise<string> {
  if (UUID_V4.test(key)) return key
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))).subarray(0, 16)
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')
}

/**
 * Whether Brevo refused a request because it has had its key. Both words are in the list of errors at
 * https://developers.brevo.com/reference/send-transac-email, which doesn't say more about them.
 */
export function hasHadKey(answer: unknown): boolean {
  const { code, message } = (answer ?? {}) as { code?: unknown; message?: unknown }
  return [code, message].some((word) => word === 'duplicate_request' || word === 'Request already processed')
}
