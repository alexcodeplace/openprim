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
  error: Error | null
  reset(): void
}

export function useUpload(client: MediaClient): UseUploadResult {
  const [pending, setPending] = useState(false)
  const [progress, setProgress] = useState(0)
  const [item, setItem] = useState<MediaItem | null>(null)
  const [error, setError] = useState<Error | null>(null)
  const clientRef = useRef(client)
  clientRef.current = client
  const inFlightRef = useRef(false)

  const reset = useCallback(() => {
    setError(null)
    setItem(null)
    setProgress(0)
  }, [])

  const upload = useCallback((file: File, opts?: { signal?: AbortSignal }): Promise<MediaItem> => {
    const work = (async () => {
      if (inFlightRef.current) throw new UploadInFlightError()
      inFlightRef.current = true
      setPending(true)
      reset()
      try {
        const sent = await clientRef.current.upload(file, { signal: opts?.signal, onProgress: setProgress })
        setProgress(1)
        setItem(sent)
        return sent
      } catch (e) {
        const err = e instanceof Error ? e : new Error(String(e))
        setError(err)
        throw err
      } finally {
        inFlightRef.current = false
        setPending(false)
      }
    })()
    // It is in `error`, too, so nobody has to catch it who does not wait.
    work.catch(() => undefined)
    return work
  }, [reset])

  return { upload, pending, progress, item, error, reset }
}
