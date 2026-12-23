const encoder = new TextEncoder()

/**
 * SHA-256 of a source text, as hex. Spaces around it and equivalent Unicode sequences make no difference, so an edit of
 * those alone leaves its translations as they are.
 */
export async function hashSource(text: string): Promise<string> {
  const normalized = text.normalize('NFC').trim()
  const data = encoder.encode(normalized)
  const digest = await crypto.subtle.digest('SHA-256', data)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
