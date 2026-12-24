import { httpCalls, type HttpOptions } from '@openprim/util/calls/browser'
import type { NotificationClient } from './client.js'

/**
 * The client for `handleInbox` of `@openprim/notifications/http` at this address. Make it once, outside your components, because the bell and
 * the list follow each other when they have the same client.
 */
export function httpInbox(url: string, options?: HttpOptions): NotificationClient {
  const { read, write } = httpCalls(url, options)
  return {
    list: (query) => read('list', query),
    unreadCount: () => read('unreadCount'),
    async markRead(ids) { await write('markRead', { ids }) },
  }
}
