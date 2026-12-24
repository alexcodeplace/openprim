import { handleInbox } from '@openprim/notifications/http'
import type { NotificationRecord, NotificationStore } from '@openprim/notifications/inbox'
import { isHttpError } from '@openprim/util/calls/browser'
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { httpInbox, useNotifications } from './index.js'

const SITE = 'https://app.example.com'

/** An inbox in memory, behind the real server side. */
function serve(titles: string[]) {
  const items: NotificationRecord[] = titles.map((title) => ({ id: title, userId: 'ann', title, createdAt: '2026-12-24T00:00:00.000Z', readAt: null }))
  const store: NotificationStore = {
    put: async () => { throw new Error('not needed') },
    async list(userId, { cursor = '0', limit = 2, unreadOnly } = {}) {
      const found = items.filter((item) => item.userId === userId && !(unreadOnly && item.readAt))
      const start = Number(cursor), end = start + (Number.isNaN(limit) ? 2 : limit)
      return { items: found.slice(start, end), nextCursor: end < found.length ? String(end) : null }
    },
    unreadCount: async (userId) => items.filter((item) => item.userId === userId && !item.readAt).length,
    async markRead(userId, ids) {
      for (const item of items) if (item.userId === userId && (ids === 'all' || ids.includes(item.id))) item.readAt = '2026-12-24T01:00:00.000Z'
    },
  }
  let user: { userId: string } | null = { userId: 'ann' }
  // A browser adds the address of the page to a relative one, and its origin to a change.
  const fetch = vi.fn((url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    if (init.method === 'POST') headers.set('origin', SITE)
    return handleInbox(new Request(new URL(url, SITE).href, { ...init, headers }), { store, origin: SITE, actor: () => user })
  })
  vi.stubGlobal('fetch', fetch)
  return { fetch, signOut: () => { user = null } }
}

afterEach(() => vi.unstubAllGlobals())

describe('httpInbox and handleInbox', () => {
  let server: ReturnType<typeof serve>
  beforeEach(() => { server = serve(['a', 'b', 'c']) })

  it('pass pages, numbers and changes to each other', async () => {
    const inbox = httpInbox('/api/inbox')
    expect(await inbox.list()).toMatchObject({ items: [{ id: 'a' }, { id: 'b' }], nextCursor: '2' })
    expect(await inbox.list({ cursor: '2' })).toMatchObject({ items: [{ id: 'c' }], nextCursor: null })
    expect(await inbox.unreadCount()).toBe(3)
    await inbox.markRead(['a'])
    expect(await inbox.list({ unreadOnly: true, limit: 1 })).toMatchObject({ items: [{ id: 'b' }], nextCursor: '1' })
    await inbox.markRead('all')
    expect(await inbox.unreadCount()).toBe(0)
  })

  it('fill the hook, up to the last page', async () => {
    const inbox = httpInbox('/api/inbox')
    const { result } = renderHook(() => useNotifications(inbox))
    await waitFor(() => expect(result.current.items).toHaveLength(2))
    expect([result.current.unread, result.current.hasMore]).toEqual([3, true])
    await act(() => result.current.loadMore())
    expect(result.current.items.map(({ id }) => id)).toEqual(['a', 'b', 'c'])
    expect(result.current.hasMore).toBe(false)
  })

  it('tell the visitor what the server said', async () => {
    server.signOut()
    const error = await httpInbox('/api/inbox').list().catch((reason: unknown) => reason)
    expect(isHttpError(error)).toBe(true)
    expect(error).toMatchObject({ code: 'INVALID_SESSION', message: 'Please sign in.' })
  })

  it('keeps the query of your address, and copes with an answer that is not ours', async () => {
    await httpInbox('/api/inbox?team=7').unreadCount()
    expect(server.fetch).toHaveBeenLastCalledWith(expect.stringMatching(/^\/api\/inbox\?team=7&call=unreadCount&/), { credentials: 'same-origin' })
    vi.stubGlobal('fetch', async () => new Response('<h1>Bad gateway</h1>', { status: 502 }))
    await expect(httpInbox('/api/inbox').markRead('all')).rejects.toMatchObject({ code: 'NOT_OURS', status: 502 })
  })
})
