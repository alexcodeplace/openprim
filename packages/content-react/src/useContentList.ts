import type { ContentEntry, EntryList, EntryQuery } from '@openprim/content'
import { useList, type List, type LoadOptions } from '@openprim/util/react'
import { useState } from 'react'
import type { ContentClient } from './client.js'
import { withDates } from './dates.js'

export interface ContentList extends List<ContentEntry> {
  /** How many fit, when the query has `withTotal`. */
  total?: number
  /** How many there are for each status, when the query has `withStatusCounts`. */
  statusCounts?: Readonly<Record<string, number>>
}

const countsOf = ({ total, statusCounts }: Pick<EntryList, 'total' | 'statusCounts'> = {}) => ({ total, statusCounts })

/** The entries that fit, page by page. Another `query` starts again with the first page. */
export function useContentList(client: ContentClient, query: EntryQuery = {}, { initialData }: LoadOptions<EntryList> = {}): ContentList {
  const [counts, setCounts] = useState(() => countsOf(initialData))
  const list = useList(
    async ({ cursor, signal }) => {
      // One count is enough, so only the first page asks for it.
      const page = await client.list(cursor ? { ...query, cursor, page: undefined, withTotal: undefined, withStatusCounts: undefined } : query)
      if (!cursor && !signal.aborted) setCounts(countsOf(page))
      return { items: page.items.map(withDates), nextCursor: page.nextCursor }
    },
    [JSON.stringify(query)],
    { initialData: initialData && { items: initialData.items.map(withDates), nextCursor: initialData.nextCursor } },
  )
  return { ...list, ...counts }
}
