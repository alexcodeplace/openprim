import type { NotificationRecord } from '@openprim/notifications/inbox'
import { useCall, useList, useListWithCall } from '@openprim/util/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { NotificationClient } from './client.js'

function toError(e: unknown): Error {
  return e instanceof Error ? e : new Error(String(e))
}

function isHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden'
}

type Ids = string[] | 'all'

function withRead(items: NotificationRecord[], ids: Ids): NotificationRecord[] {
  const now = new Date().toISOString()
  return items.map((item) => (item.readAt || (ids !== 'all' && !ids.includes(item.id)) ? item : { ...item, readAt: now }))
}

/** The hooks that show the same inbox, so that the bell hears what the list marked as read. */
const inboxes = new WeakMap<NotificationClient, Set<(ids: Ids) => void>>()

/**
 * Loads the first page and the unread count, and with `pollMs` asks for the count again every `pollMs`. A hidden tab
 * is not polled: a poll that came due while hidden is sent once when the tab is visible again. A poll that comes due
 * while the last one is unanswered is skipped. Hooks with the same `client` hear of each other's `markRead`.
 * When `markRead` or `loadMore` fails, it throws, and `error` says why.
 */
export function useNotifications(client: NotificationClient, opts?: { pollMs?: number }) {
  // Both belong to a client. Another one may stand for another person.
  const [counted, setCounted] = useState({ client, count: 0 })
  const unread = counted.client === client ? counted.count : 0
  const [lost, setLost] = useState<{ client: NotificationClient; error: Error } | null>(null)

  const list = useList(async ({ cursor, signal }) => {
    setLost(null)
    if (cursor) return client.list({ cursor })
    const [page, count] = await Promise.all([client.list(), client.unreadCount()])
    if (!signal.aborted) tell(client, count)
    return page
  }, [], { client })
  const { setItems } = list

  const latest = useRef({ client, items: list.items, unread, loading: list.loading })
  latest.current = { client, items: list.items, unread, loading: list.loading }
  /** How often somebody has marked something here, and how often the server has counted. */
  const marks = useRef(0)
  const answers = useRef(0)
  const tell = useCallback((from: NotificationClient, count: number) => {
    if (latest.current.client !== from) return
    answers.current += 1
    setCounted({ client: from, count })
  }, [])
  // Outlives one polling effect, so a changed pollMs cannot start a second request beside the old one.
  const pollInFlightRef = useRef(false)

  const hearRef = useRef<(ids: Ids) => void>(undefined)
  useEffect(() => {
    let cancelled = false
    const hear = async (ids: Ids) => {
      setItems((prev) => withRead(prev, ids))
      try {
        const count = await client.unreadCount()
        if (!cancelled) tell(client, count)
      } catch (e: unknown) {
        if (!cancelled) setLost({ client, error: toError(e) })
      }
    }
    const inbox = inboxes.get(client) ?? new Set()
    inboxes.set(client, inbox.add(hear))
    hearRef.current = hear
    return () => {
      cancelled = true
      inbox.delete(hear)
    }
  }, [client, setItems, tell])

  const marking = useCall(async (ids: Ids): Promise<void> => {
    const { items, unread } = latest.current
    const marked = items.filter((item) => (ids === 'all' || ids.includes(item.id)) && !item.readAt).map(({ id }) => id)
    const taken = ids === 'all' ? unread : Math.min(unread, marked.length)
    const before = answers.current
    const count = (change: number) => setCounted((now) => (now.client === client ? { client, count: Math.max(0, now.count + change) } : now))
    marks.current += 1
    setItems((all) => withRead(all, ids))
    count(-taken)
    try {
      await client.markRead(ids)
    } catch (e: unknown) {
      // Only what this call has changed: the next page can have come meanwhile, and the server can have counted again.
      setItems((all) => all.map((item) => (marked.includes(item.id) ? { ...item, readAt: null } : item)))
      if (answers.current === before) count(taken)
      throw e
    }
    // The others ask again, and so does this one when it has an answer from before, or waits for one.
    const again = answers.current !== before || latest.current.loading
    for (const hear of inboxes.get(client) ?? []) if (again || hear !== hearRef.current) hear(ids)
  }, [client])

  useEffect(() => {
    const pollMs = opts?.pollMs
    if (!pollMs) return

    let cancelled = false
    let dueWhileHidden = false
    let timer = setTimeout(poll, pollMs)

    function poll() {
      dueWhileHidden = isHidden()
      if (dueWhileHidden) return // no timer until the tab is visible again
      timer = setTimeout(poll, pollMs)
      if (!pollInFlightRef.current) void refreshUnread()
    }

    async function refreshUnread() {
      pollInFlightRef.current = true
      const { client } = latest.current
      const turn = marks.current
      try {
        const count = await client.unreadCount()
        if (cancelled) return
        // A number from before `markRead` would bring the old one back.
        if (turn === marks.current) tell(client, count)
        setLost(null)
      } catch (e: unknown) {
        if (!cancelled) setLost({ client, error: toError(e) })
      } finally {
        pollInFlightRef.current = false
      }
    }

    function onVisibilityChange() {
      if (dueWhileHidden) poll()
    }

    const page = typeof document === 'undefined' ? undefined : document
    page?.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      cancelled = true
      clearTimeout(timer)
      page?.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [opts?.pollMs, tell])

  const { items, loading, hasMore, loadingMore, reload, loadMore } = useListWithCall(list, marking)
  return {
    items, loading, hasMore, loadingMore, reload, loadMore, unread, markRead: marking.run,
    get error() {
      return marking.error ?? list.error ?? (lost?.client === client ? lost.error : null)
    },
  }
}
