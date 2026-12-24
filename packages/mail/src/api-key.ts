import { MailValidationError } from './index.js'

/** The options in the place of the key would go out as "[object Object]", and the provider would only say that the key is wrong. */
export function checkIsText(key: unknown): asserts key is string {
  if (typeof key !== 'string') throw new MailValidationError('the API key has to be text', 'apiKey')
}

/** Refuses a key with a letter that no request can carry. The runtime would refuse the request, and every other one with it. */
export function checkApiKey(key: string): void {
  try {
    new Headers({ key })
  } catch {
    throw new MailValidationError('invalid API key', 'apiKey')
  }
}
