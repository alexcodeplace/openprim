import { useCall } from '@openprim/util/react'
import { useCallback, useMemo, useRef, useState } from 'react'
import type { ContentEntry, ContentWriteInput } from '@openprim/content'
import type { ContentClient } from './client.js'
import { withDates } from './dates.js'
import { ContentEntryNotSavedError } from './errors.js'

/** One entry on the screen. What a call brings back goes to the entry it was made for, also when somebody has opened another one. */
interface Desk {
  client: ContentClient
  entry: ContentEntry | null
  /** Ends when the calls so far have ended. */
  last: Promise<unknown>
}

/**
 * One entry and what can be done with it. Pass `null` for a new one: the first `save` creates it. Calls run one after the other, so each has the
 * version that the one before has saved. When a call fails, it throws, and `error` says why.
 */
export function useContentEntry(client: ContentClient, initial: ContentEntry | null) {
  // The same version in a new object is no other entry.
  const given = initial ? `${initial.id} ${new Date(initial.updatedAt).getTime()}` : ''
  const desk = useMemo((): Desk => ({ client, entry: initial, last: Promise.resolve() }), [client, given])
  const [shown, setShown] = useState({ desk, entry: initial })
  const entry = shown.desk === desk ? shown.entry : initial
  const latest = useRef(desk)
  latest.current = desk

  const call = useCall((work: (desk: Desk) => Promise<unknown>) => {
    const turn = desk.last.then(() => work(desk))
    desk.last = turn.catch(() => undefined)
    return turn
  }, [desk])
  const run = call.run as <T>(work: (desk: Desk) => Promise<T>) => Promise<T>

  const show = useCallback(<T extends ContentEntry | null>(desk: Desk, next: T): T => {
    desk.entry = next
    if (latest.current === desk) setShown({ desk, entry: next })
    return next
  }, [])

  const save = useCallback(
    ({ type, ...values }: ContentWriteInput) =>
      run(async (desk) => {
        const { client, entry } = desk
        return show(desk, withDates(await (entry ? client.update(entry.id, values, { version: entry.updatedAt }) : client.create({ type, ...values }))))
      }),
    [run, show],
  )

  const act = useCallback(
    (name: 'publish' | 'unpublish' | 'trash' | 'restore') => run(async (desk) => show(desk, withDates(await desk.client[name](idOf(desk.entry, name))))),
    [run, show],
  )
  const publish = useCallback(() => act('publish'), [act])
  const unpublish = useCallback(() => act('unpublish'), [act])
  const trash = useCallback(() => act('trash'), [act])
  const restore = useCallback(() => act('restore'), [act])
  const schedule = useCallback((at: Date) => run(async (desk) => show(desk, withDates(await desk.client.schedule(idOf(desk.entry, 'schedule'), at)))), [run, show])
  const remove = useCallback(
    () =>
      run(async (desk) => {
        await desk.client.remove(idOf(desk.entry, 'remove'))
        show(desk, null)
      }),
    [run, show],
  )

  return { entry, pending: call.pending, save, publish, schedule, unpublish, trash, restore, remove, get error() { return call.error } }
}

function idOf(entry: ContentEntry | null, action: string): string {
  if (!entry) throw new ContentEntryNotSavedError(action)
  return entry.id
}

export type UseContentEntryResult = ReturnType<typeof useContentEntry>
