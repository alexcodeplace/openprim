import { MailValidationError } from './index.js'

/** Refuses a key that is missing, empty or not text, or that has a letter that no request can carry. It does not repeat the key. */
export function checkApiKey(key: string): void {
  try {
    if (!key.trim()) throw key
    new Headers({ key })
  } catch {
    throw new MailValidationError('invalid API key', 'apiKey')
  }
}
