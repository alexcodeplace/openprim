import type { NotificationRecord } from '@openprim/notifications/inbox'
import { useList } from '@openprim/util/react'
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
  const [unread, setUnread] = useState(0)
  const [failed, setFailed] = useState<Error | null>(null)
  const { setItems, error, ...list } = useList(async ({ cursor, signal }) => {
    setFailed(null)
    if (cursor) return client.list({ cursor })
    const [page, count] = await Promise.all([client.list(), client.unreadCount()])
    if (!signal.aborted) setUnread(count)
    return page
  })

  const latest = useRef({ client, items: list.items, unread })
  latest.current = { client, items: list.items, unread }
  // Outlives one polling effect, so a changed pollMs cannot start a second request beside the old one.
  const pollInFlightRef = useRef(false)

  const hearRef = useRef<(ids: Ids) => void>(undefined)
  useEffect(() => {
    let cancelled = false
    const hear = async (ids: Ids) => {
      setItems((prev) => withRead(prev, ids))
      try {
        const count = await client.unreadCount()
        if (!cancelled) setUnread(count)
      } catch (e: unknown) {
        if (!cancelled) setFailed(toError(e))
      }
    }
    const inbox = inboxes.get(client) ?? new Set()
    inboxes.set(client, inbox.add(hear))
    hearRef.current = hear
    return () => {
      cancelled = true
      inbox.delete(hear)
    }
  }, [client, setItems])

  const markRead = useCallback((ids: Ids): Promise<void> => {
    const work = (async () => {
      const { client, items, unread } = latest.current
      const marked = items.filter((item) => (ids === 'all' || ids.includes(item.id)) && !item.readAt).map(({ id }) => id)
      const newlyRead = ids === 'all' ? unread : marked.length
      setFailed(null)
      setItems((all) => withRead(all, ids))
      setUnread((count) => Math.max(0, count - newlyRead))
      try {
        await client.markRead(ids)
        for (const hear of inboxes.get(client) ?? []) if (hear !== hearRef.current) hear(ids)
      } catch (e: unknown) {
        // Only what this call has changed: the next page can have come meanwhile.
        setItems((all) => all.map((item) => (marked.includes(item.id) ? { ...item, readAt: null } : item)))
        setUnread(unread)
        const err = toError(e)
        setFailed(err)
        throw err
      }
    })()
    // It is in `error`, too, so nobody has to catch it who does not wait.
    work.catch(() => undefined)
    return work
  }, [setItems])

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
      try {
        const count = await latest.current.client.unreadCount()
        if (!cancelled) setUnread(count)
      } catch (e: unknown) {
        if (!cancelled) setFailed(toError(e))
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
  }, [opts?.pollMs])

  return { ...list, unread, error: error ?? failed, markRead }
}
