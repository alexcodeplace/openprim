/** What a person can read of an error: its own words, or yours. */
export function errorText(error: unknown, otherwise = 'Something went wrong. Please try again.'): string {
  if (typeof error === 'string' && error) return error
  return error instanceof Error && error.message ? error.message : otherwise
}

/** Somebody stopped it, so there is nothing to say. */
export const wasStopped = (error: unknown): boolean => (error as { name?: unknown } | null | undefined)?.name === 'AbortError'
