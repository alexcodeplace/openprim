import { useCallback, useEffect, useRef, useState } from 'react'
import type { ContentEntry, ContentWriteInput } from '@openprim/content'
import type { ContentClient } from './client.js'
import { withDates } from './dates.js'
import { ContentEntryNotSavedError } from './errors.js'

/** One entry and what can be done with it. Pass `null` for a new one: the first `save` creates it. When a call fails, it throws, and `error` says why. */
export function useContentEntry(client: ContentClient, initial: ContentEntry | null) {
  const [entry, setEntry] = useState<ContentEntry | null>(initial)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<Error | null>(null)

  const latest = useRef({ client, entry })
  latest.current = { client, entry }

  useEffect(() => {
    setEntry(initial)
    setError(null)
  }, [initial])

  const run = useCallback(<T>(change: (client: ContentClient, entry: ContentEntry | null) => Promise<T>): Promise<T> => {
    const work = (async () => {
      setPending(true)
      setError(null)
      try {
        return await change(latest.current.client, latest.current.entry)
      } catch (e: unknown) {
        const err = e instanceof Error ? e : new Error(String(e))
        setError(err)
        throw err
      } finally {
        setPending(false)
      }
    })()
    // It is in `error`, too, so nobody has to catch it who does not wait.
    work.catch(() => undefined)
    return work
  }, [])

  const show = useCallback((changed: ContentEntry): ContentEntry => {
    const next = withDates(changed)
    // The next call can come before React draws again, and needs the new version.
    latest.current.entry = next
    setEntry(next)
    return next
  }, [])

  const save = useCallback(
    ({ type, ...values }: ContentWriteInput) =>
      run(async (client, entry) => show(await (entry ? client.update(entry.id, values, { version: entry.updatedAt }) : client.create({ type, ...values })))),
    [run, show],
  )

  const act = useCallback(
    (name: 'publish' | 'unpublish' | 'trash' | 'restore') => run(async (client, entry) => show(await client[name](idOf(entry, name)))),
    [run, show],
  )
  const publish = useCallback(() => act('publish'), [act])
  const unpublish = useCallback(() => act('unpublish'), [act])
  const trash = useCallback(() => act('trash'), [act])
  const restore = useCallback(() => act('restore'), [act])
  const schedule = useCallback((at: Date) => run(async (client, entry) => show(await client.schedule(idOf(entry, 'schedule'), at))), [run, show])
  const remove = useCallback(
    () =>
      run(async (client, entry) => {
        await client.remove(idOf(entry, 'remove'))
        latest.current.entry = null
        setEntry(null)
      }),
    [run],
  )

  return { entry, pending, error, save, publish, schedule, unpublish, trash, restore, remove }
}

function idOf(entry: ContentEntry | null, action: string): string {
  if (!entry) throw new ContentEntryNotSavedError(action)
  return entry.id
}

export type UseContentEntryResult = ReturnType<typeof useContentEntry>
