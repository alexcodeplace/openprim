import { useCall, useList, useListWithCall, type List, type LoadOptions, type Page } from '@openprim/util/react'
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
export function useMediaLibrary(client: MediaClient, { limit, ...options }: MediaLibraryOptions = {}): UseMediaLibraryResult {
  const list = useList(({ cursor }) => client.list({ cursor, limit }), [limit], { ...options, client })
  const { setItems } = list
  const removal = useCall(async (key: string) => {
    await client.remove(key)
    setItems((items) => items.filter((item) => item.key !== key))
  }, [client])
  return Object.assign(useListWithCall(list, removal), { remove: removal.run })
}
