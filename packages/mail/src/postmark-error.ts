import { MailProviderError } from './index.js'

/** What the SDK throws. Postmark's own words can quote an address, so they are only in the cause. */
export function toPostmarkError(error: unknown): MailProviderError {
  const status = (error as { statusCode?: number } | undefined)?.statusCode ?? 0
  return new MailProviderError(`postmark request failed${status ? ` (${status})` : ''}`, 'postmark', status === 429 || status >= 500, error)
}
