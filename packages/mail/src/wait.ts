/**
 * How long a provider asks an app to wait after too many requests (ms), when it says so. Its header has a number of seconds,
 * or, at SendGrid, the second since 1970 at which it takes requests again. The adapters for Resend and SendGrid do the same
 * in one line of their own, because every plain email carries it.
 */
export function waitMs({ status, headers }: Response, header: string): number | undefined {
  const ms = Number(headers.get(header)) * 1000
  return status === 429 ? Math.max(0, ms > 1e12 ? ms - Date.now() : ms) || undefined : undefined
}
