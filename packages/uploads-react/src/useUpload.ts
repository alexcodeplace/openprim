import { useCall } from '@openprim/util/react'
import { useCallback, useRef, useState } from 'react'
import type { MediaClient, MediaItem } from './client.js'
import { UploadInFlightError } from './errors.js'

export interface UseUploadResult {
  /** Sends one file. When it fails, it throws, and `error` says why. */
  upload(file: File, opts?: { signal?: AbortSignal }): Promise<MediaItem>
  pending: boolean
  /** From 0 to 1. */
  progress: number
  /** The last file, once it has arrived. */
  item: MediaItem | null
  readonly error: Error | null
  reset(): void
}

interface Sent {
  /** Through whom it was sent. Another client may stand for another person. */
  client: MediaClient
  progress: number
  item: MediaItem | null
}

export function useUpload(client: MediaClient): UseUploadResult {
  const nothing: Sent = { client, progress: 0, item: null }
  const [state, setState] = useState(nothing)
  const { progress, item } = state.client === client ? state : nothing
  const latest = useRef(client)
  latest.current = client
  const inFlight = useRef<MediaClient | null>(null)

  const show = useCallback((from: MediaClient, next: Partial<Sent>) => {
    if (latest.current !== from) return
    setState((before) => ({ ...(before.client === from ? before : { progress: 0, item: null }), ...next, client: from }))
  }, [])

  const call = useCall(async (file: File, opts?: { signal?: AbortSignal }) => {
    show(client, { progress: 0, item: null })
    try {
      const sent = await client.upload(file, { signal: opts?.signal, onProgress: (done) => show(client, { progress: done }) })
      show(client, { progress: 1, item: sent })
      return sent
    } finally {
      if (inFlight.current === client) inFlight.current = null
    }
  }, [client])
  const { run, pending, forget } = call

  const upload = useCallback((file: File, opts?: { signal?: AbortSignal }): Promise<MediaItem> => {
    // Nothing changes for the file that is on its way, so this is not in `error`.
    if (inFlight.current === latest.current) return Promise.reject(new UploadInFlightError())
    inFlight.current = latest.current
    return run(file, opts)
  }, [run])
  const reset = useCallback(() => {
    forget()
    show(latest.current, { progress: 0, item: null })
  }, [forget, show])

  return { upload, pending, progress, item, reset, get error() { return call.error } }
}
