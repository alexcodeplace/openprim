import { MailValidationError } from './index.js'

/** Refuses a key with a letter that no request can carry. The runtime would refuse the request, and every other one with it. */
export function checkApiKey(key: string): void {
  try {
    new Headers({ key })
  } catch {
    throw new MailValidationError('invalid API key', 'apiKey')
  }
}
