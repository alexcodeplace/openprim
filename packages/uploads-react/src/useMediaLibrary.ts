import { useCall, useList, type List, type LoadOptions, type Page } from '@openprim/util/react'
import { useState } from 'react'
import type { MediaClient, MediaItem } from './client.js'

export interface MediaLibraryOptions extends LoadOptions<Page<MediaItem>> {
  /** How many come at once. Your server decides when you leave it out. */
  limit?: number
}

export interface UseMediaLibraryResult extends Omit<List<MediaItem>, 'setItems'> {
  /** Deletes a file. When it fails, it throws, `error` says why, and the file stays in the list. */
  remove(key: string): Promise<void>
}

/** The files of your library, page by page. */
export function useMediaLibrary(client: MediaClient, { limit, initialData }: MediaLibraryOptions = {}): UseMediaLibraryResult {
  const [notRemoved, setNotRemoved] = useState<Error | null>(null)
  const { setItems, error, ...list } = useList(
    ({ cursor }) => {
      setNotRemoved(null)
      return client.list({ cursor, limit })
    },
    [limit],
    { initialData },
  )
  const { run: remove } = useCall(async (key: string) => {
    setNotRemoved(null)
    try {
      await client.remove(key)
    } catch (reason) {
      setNotRemoved(reason instanceof Error ? reason : new Error(String(reason)))
      throw reason
    }
    setItems((items) => items.filter((item) => item.key !== key))
  })
  return { ...list, error: error ?? notRemoved, remove }
}
