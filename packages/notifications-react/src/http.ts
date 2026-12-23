import type { NotificationClient } from './client.js'
import { NotificationClientError } from './errors.js'

/**
 * The client for `handleInbox` of `@openprim/notifications/http` at this address. Make it once, outside your components, because the bell and
 * the list follow each other when they have the same client.
 */
export function httpInbox(url: string): NotificationClient {
  async function ask(query: Record<string, string>, init?: RequestInit): Promise<Response> {
    const search = new URLSearchParams(query).toString()
    const response = await fetch(search ? `${url}${url.includes('?') ? '&' : '?'}${search}` : url, { credentials: 'same-origin', ...init })
    if (response.ok) return response
    const { code, message } = ((await response.json().catch(() => null)) as { error?: { code?: unknown; message?: unknown } } | null)?.error ?? {}
    throw new NotificationClientError(
      typeof message === 'string' ? message : `The inbox answered with ${response.status}`,
      typeof code === 'string' ? code : undefined,
    )
  }

  return {
    async list({ limit, cursor, unreadOnly } = {}) {
      const response = await ask({
        ...(limit === undefined ? {} : { limit: String(limit) }),
        ...(cursor ? { cursor } : {}),
        ...(unreadOnly ? { unreadOnly: 'true' } : {}),
      })
      return await response.json() as Awaited<ReturnType<NotificationClient['list']>>
    },
    async unreadCount() {
      return (await (await ask({ count: 'unread' })).json() as { unread: number }).unread
    },
    async markRead(ids) {
      await ask({}, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids }) })
    },
  }
}
