import type { PortableQuerier } from '@openprim/db/sqlite/d1'
import { flag, handleCalls, maybe, number, orNull, read, text, write, type CallOptions, type Reads } from '@openprim/util/calls'
import { clampLimit } from './inbox-cursor.js'
import type { NotificationsSchema } from './inbox-schema.js'
import { createDbNotificationStore, InboxValidationError, type NotificationStore } from './inbox.js'

/** Your database, or a store of your own. */
type InboxSource =
  | { db: PortableQuerier<NotificationsSchema>; store?: undefined }
  | { store: NotificationStore; db?: undefined }

export type HandleInboxOptions = InboxSource & Omit<CallOptions, 'actor'> & {
  /**
   * Who is signed in, from your session and never from the request itself. Null when nobody is. What you set on `answer`, such as the
   * cookie of a renewed session, reaches the browser.
   */
  actor(answer: Headers): { userId: string } | null | Promise<{ userId: string } | null>
}

const TEXTS = {
  INVALID_CURSOR: 'This page of the list is not there. Please load it again.',
  INBOX_VALIDATION: 'We could not tell which notifications you mean.',
}

/** Any text that a database can keep. */
const ID = /^[^\u0000-\u001f\p{Surrogate}]{1,200}$/u

const idsOrAll: Reads<string[] | 'all'> = (value) => {
  if (value === 'all') return value
  if (Array.isArray(value) && value.every((id): id is string => typeof id === 'string' && ID.test(id))) return value
  throw new InboxValidationError('ids', "has to be a list of IDs, or 'all'")
}

/** The server side of the inbox, at one address. `httpInbox` of `@openprim/notifications-react` speaks to it. */
export async function handleInbox(request: Request, options: HandleInboxOptions): Promise<Response> {
  const store = options.store ?? createDbNotificationStore(options.db)
  const { origin, report, texts } = options
  return handleCalls(request, {
    origin, report, texts: { ...TEXTS, ...texts },
    async actor(answer) {
      const user = await options.actor(answer)
      // Everybody may read their own, so no rights are needed.
      return user && { userId: user.userId, capabilities: [] }
    },
  }, {
    list: read({ limit: maybe(number), cursor: maybe(orNull(text)), unreadOnly: maybe(flag) }, ({ limit, cursor, unreadOnly }, { userId }) => store.list(userId, {
      cursor: cursor || undefined,
      // A store of your own gets a sensible number too, whatever the visitor asked for.
      limit: limit === undefined ? undefined : clampLimit(limit),
      unreadOnly,
    })),
    unreadCount: read({}, (_input, { userId }) => store.unreadCount(userId)),
    markRead: write({ ids: idsOrAll }, ({ ids }, { userId }) => store.markRead(userId, ids)),
    // A thousand IDs, the most that can be marked at once, fit in well.
  }, { maxBytes: 64 * 1024 })
}
