/**
 * How long a provider asks an app to wait after too many requests (ms), when it says so. Its header has a number of seconds,
 * or, at SendGrid, the second since 1970 at which it takes requests again.
 */
export function waitMs({ status, headers }: Response, header: string): number | undefined {
  const ms = Number(headers.get(header) || NaN) * 1000
  if (status !== 429 || !(ms >= 0)) return undefined
  return ms > 1e12 ? Math.max(0, ms - Date.now()) : ms
}
