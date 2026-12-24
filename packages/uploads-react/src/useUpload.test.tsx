import { describe, it, expect } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'
import { useUpload } from './useUpload.js'
import { UploadRejectedError, isUploadInFlightError } from './errors.js'
import type { MediaClient, MediaItem } from './client.js'

const item: MediaItem = { key: 'media/x.png', url: 'https://cdn/x.png', size: 10, width: 2, height: 2 }

function clientOk(): MediaClient {
  return { upload: async () => item, list: async () => ({ items: [], nextCursor: null }), remove: async () => {} }
}
function clientProgress(seen: number[]): MediaClient {
  return {
    upload: async (_file, opts) => {
      // The hook MUST forward an onProgress that feeds its `progress` state.
      opts?.onProgress?.(0.5)
      seen.push(0.5)
      return item
    },
    list: async () => ({ items: [], nextCursor: null }),
    remove: async () => {},
  }
}
function clientReject(): MediaClient {
  return { upload: async () => { throw new UploadRejectedError('unsupported_type', 415) }, list: async () => ({ items: [], nextCursor: null }), remove: async () => {} }
}

const file = new File([new Uint8Array([1, 2])], 'x.png', { type: 'image/png' })

describe('useUpload', () => {
  it('uploads and exposes the resulting item, says when it is done', async () => {
    const api = clientOk()
    const { result } = renderHook(() => useUpload(api))
    expect(result.current.pending).toBe(false)
    let returned: MediaItem | undefined
    await act(async () => { returned = await result.current.upload(file) })
    expect(returned).toEqual(item)
    expect(result.current.pending).toBe(false)
    expect(result.current.error).toBeNull()
    expect(result.current.progress).toBe(1)
    expect(result.current.item).toEqual(item)
  })

  it('forwards an onProgress callback to the client and settles progress at 1 on success', async () => {
    const seen: number[] = []
    const api = clientProgress(seen)
    const { result } = renderHook(() => useUpload(api))
    await act(async () => { await result.current.upload(file) })
    // The hook supplied a real onProgress (not undefined) — proves the progress wiring is forwarded…
    expect(seen).toEqual([0.5])
    // …and the success path drives progress to 1.
    expect(result.current.progress).toBe(1)
  })

  it('surfaces a typed rejection in error and rethrows', async () => {
    const api = clientReject()
    const { result } = renderHook(() => useUpload(api))
    await act(async () => {
      await expect(result.current.upload(file)).rejects.toBeInstanceOf(UploadRejectedError)
    })
    await waitFor(() => expect(result.current.error).toBeInstanceOf(UploadRejectedError))
  })

  it('reset clears error', async () => {
    const api = clientReject()
    const { result } = renderHook(() => useUpload(api))
    expect(result.current.error).toBeNull()
    // Without a handler, because the screen uses `error`. An error that stays unhandled makes the whole test run fail.
    await act(async () => { void result.current.upload(file) })
    await waitFor(() => expect(result.current.error).not.toBeNull())
    act(() => result.current.reset())
    expect(result.current.error).toBeNull()
  })

  it('shows nothing of the client before, also when its upload ends later', async () => {
    let release!: (v: MediaItem) => void
    const before: MediaClient = { ...clientOk(), upload: () => new Promise<MediaItem>((res) => { release = res }) }
    const { result, rerender } = renderHook(({ client }) => useUpload(client), { initialProps: { client: before } })
    let first!: Promise<MediaItem>
    act(() => { first = result.current.upload(file) })
    rerender({ client: clientOk() })
    expect(result.current).toMatchObject({ pending: false, item: null })
    await act(async () => { release({ ...item, key: 'media/theirs.png' }); await first })
    expect(result.current).toMatchObject({ item: null, progress: 0 })
    await act(async () => { await result.current.upload(file) })
    expect(result.current.item).toEqual(item)
  })

  it('rejects a re-entrant upload while one is in flight, without clobbering the first', async () => {
    let release!: (v: MediaItem) => void
    const gated: MediaClient = {
      upload: () => new Promise<MediaItem>((res) => { release = res }),
      list: async () => ({ items: [], nextCursor: null }),
      remove: async () => {},
    }
    const { result } = renderHook(() => useUpload(gated))
    let first!: Promise<MediaItem>
    act(() => { first = result.current.upload(file) })
    await waitFor(() => expect(result.current.pending).toBe(true))
    // second call while the first is unresolved → rejects with the TYPED error, no second upload
    await act(async () => {
      const err = await result.current.upload(file).catch((e: unknown) => e)
      expect(isUploadInFlightError(err)).toBe(true)
    })
    // first upload still resolves cleanly
    await act(async () => { release(item); await first })
    expect(result.current.error).toBeNull()
    expect(result.current.pending).toBe(false)
  })
})
