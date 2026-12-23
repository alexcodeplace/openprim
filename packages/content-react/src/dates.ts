import type { ContentEntry } from '@openprim/content'

const DATES = ['publishedAt', 'createdAt', 'updatedAt', 'deletedAt'] as const

/** JSON has no dates, so a client that passes on the server's answer has strings where `ContentEntry` says `Date`. */
export function withDates(entry: ContentEntry): ContentEntry {
  const revived = DATES.flatMap((key) => {
    const value: unknown = entry[key]
    return typeof value === 'string' || typeof value === 'number' ? [[key, new Date(value)] as const] : []
  })
  return revived.length ? { ...entry, ...Object.fromEntries(revived) } : entry
}
