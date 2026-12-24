import type { NotificationRecord } from '@openprim/notifications/inbox'
import type { Page } from '@openprim/util/react'

export type { NotificationRecord }

/**
 * Injected data seam for the browser. Every method targets the CURRENT user's
 * inbox — the consumer's route derives userId from the session, NEVER a param
 * (a browser-asserted userId would be an IDOR footgun).
 */
export interface NotificationClient {
  /** One page. `nextCursor` says where the next one starts, and is `null` at the end. */
  list(opts?: { limit?: number; cursor?: string; unreadOnly?: boolean }): Promise<Page<NotificationRecord>>
  unreadCount(): Promise<number>
  markRead(ids: string[] | 'all'): Promise<void>
}
