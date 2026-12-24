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
export function useContentList(client: ContentClient, query: EntryQuery = {}, { initialData, keepData }: LoadOptions<EntryList> = {}): ContentList {
  const key = JSON.stringify(query)
  const [counted, setCounted] = useState(() => ({ client, key, ...countsOf(initialData) }))
  const list = useList(
    async ({ cursor, signal }) => {
      // One count is enough, so only the first page asks for it.
      const page = await client.list(cursor ? { ...query, cursor, page: undefined, withTotal: undefined, withStatusCounts: undefined } : query)
      if (!cursor && !signal.aborted) setCounted({ client, key, ...countsOf(page) })
      return { items: page.items.map(withDates), nextCursor: page.nextCursor }
    },
    [key],
    { client, keepData, initialData: initialData && { items: initialData.items.map(withDates), nextCursor: initialData.nextCursor } },
  )
  const fits = counted.client === client && (counted.key === key || (keepData && list.loading))
  return Object.assign(list, countsOf(fits ? counted : undefined))
}
