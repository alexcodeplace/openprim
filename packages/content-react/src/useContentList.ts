import { useCallback, useEffect, useRef, useState } from 'react'
import type { EntryList, EntryQuery } from '@openprim/content'
import type { ContentClient } from './client.js'
import { withDates } from './dates.js'
import { stableSerializeQuery } from './stableSerialize.js'

const EMPTY: EntryList = { items: [], nextCursor: null }

export function useContentList(client: ContentClient, query?: EntryQuery) {
  const [list, setList] = useState<EntryList>(EMPTY)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<Error | null>(null)
  const [reloadToken, setReloadToken] = useState(0)

  const queryKey = stableSerializeQuery(query)
  const latest = useRef({ client, query })
  latest.current = { client, query }

  const reload = useCallback(() => {
    setReloadToken((token) => token + 1)
  }, [])

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)

    latest.current.client
      .list(latest.current.query)
      .then((result) => {
        if (!cancelled) setList({ ...result, items: result.items.map(withDates) })
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e : new Error(String(e)))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [queryKey, reloadToken])

  return { ...list, loading, error, reload }
}
