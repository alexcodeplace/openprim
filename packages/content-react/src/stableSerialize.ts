import type { EntryQuery } from '@openprim/content'

/** Stable JSON key for effect deps — query object identity is not stable across renders. */
export function stableSerializeQuery(query?: EntryQuery): string {
  if (!query) return ''
  const keys = Object.keys(query).sort() as (keyof EntryQuery)[]
  const sorted: Record<string, unknown> = {}
  for (const k of keys) {
    sorted[k] = query[k]
  }
  return JSON.stringify(sorted)
}
