import type { PortableQuerier } from '@openprim/db/sqlite/d1'
import { isSameOrigin } from '@openprim/util/csrf'
import { errorResponse, type ErrorTexts } from '@openprim/util/errors'
import { clampLimit } from './inbox-cursor.js'
import type { NotificationsSchema } from './inbox-schema.js'
import { createDbNotificationStore, InboxValidationError, type NotificationStore } from './inbox.js'

/** Your database, or a store of your own. */
type InboxSource =
  | { db: PortableQuerier<NotificationsSchema>; store?: undefined }
  | { store: NotificationStore; db?: undefined }

export type HandleInboxOptions = InboxSource & {
  /** The address of your site, such as `https://app.example.com`, or several. A change that comes from another website is refused. */
  origin: string | readonly string[]
  /**
   * Who is signed in, from your session and never from the request itself. Null when nobody is. What you set on `answer`, such as the
   * cookie of a renewed session, reaches the browser.
   */
  actor(answer: Headers): { userId: string } | null | Promise<{ userId: string } | null>
  /** What the visitor reads, by the code of the error. English unless you say otherwise. */
  texts?: Readonly<Record<string, string>>
  /** Gets what broke inside. `console.error` unless you say otherwise. */
  report?: (error: unknown) => void
}

const TEXTS: ErrorTexts = {
  INTERNAL: 'Something went wrong. Please try again.',
  INVALID_SESSION: 'Please sign in.',
  WRONG_ORIGIN: 'This has to be done on our own website.',
  METHOD_NOT_ALLOWED: 'This address does not do that.',
  INVALID_CURSOR: 'This page of the list is not there. Please load it again.',
  INBOX_VALIDATION: 'We could not tell which notifications you mean.',
}

/** A thousand IDs, the most that can be marked at once, fit in well. */
const MAX_BODY_BYTES = 64 * 1024
/** Any text that a database can keep. */
const ID = /^[^\u0000-\u001f\p{Surrogate}]{1,200}$/u

function refused(code: string, status: number): Error {
  return Object.assign(new Error(code), { publicError: { code, status } })
}

async function readText(body: ReadableStream<Uint8Array> | null): Promise<string> {
  if (!body) return ''
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  for (let size = 0; ;) {
    const { done, value } = await reader.read()
    if (done) return text + decoder.decode()
    size += value.byteLength
    if (size > MAX_BODY_BYTES) {
      void reader.cancel().catch(() => undefined)
      throw new InboxValidationError('ids', 'too long')
    }
    text += decoder.decode(value, { stream: true })
  }
}

async function readIds(request: Request): Promise<string[] | 'all'> {
  const text = await readText(request.body)
  let ids: unknown
  try {
    ids = (JSON.parse(text) as { ids?: unknown } | null)?.ids
  } catch {
    throw new InboxValidationError('ids', 'not JSON')
  }
  if (ids === 'all') return ids
  if (!Array.isArray(ids) || !ids.every((id): id is string => typeof id === 'string' && ID.test(id))) {
    throw new InboxValidationError('ids', "has to be a list of IDs, or 'all'")
  }
  return ids
}

async function answerTo(request: Request, options: HandleInboxOptions, answer: Headers): Promise<Response> {
  const { method } = request
  if (method !== 'GET' && method !== 'POST') {
    answer.set('allow', 'GET, POST')
    throw refused('METHOD_NOT_ALLOWED', 405)
  }
  if (method === 'POST') {
    const origins = typeof options.origin === 'string' ? [options.origin] : options.origin
    if (!isSameOrigin(request.headers, origins.map((origin) => new URL(origin).origin))) throw refused('WRONG_ORIGIN', 403)
  }
  const user = await options.actor(answer)
  if (!user?.userId) throw refused('INVALID_SESSION', 401)
  const store = options.store ?? createDbNotificationStore(options.db)

  if (method === 'POST') {
    await store.markRead(user.userId, await readIds(request))
    return new Response(null, { status: 204 })
  }
  const query = new URL(request.url).searchParams
  const limit = query.get('limit')
  if (query.get('count') === 'unread') return Response.json({ unread: await store.unreadCount(user.userId) })
  return Response.json(await store.list(user.userId, {
    cursor: query.get('cursor') || undefined,
    // A store of your own gets a sensible number too, whatever the visitor asked for.
    limit: limit === null ? undefined : clampLimit(Number(limit)),
    unreadOnly: query.get('unreadOnly') === 'true',
  }))
}

/**
 * The server side of the inbox at one address: `GET` for a page of notifications, `GET ?count=unread` for the number, and `POST` with
 * `{ ids }` to mark some or `'all'` as read. `httpInbox` of `@openprim/notifications-react` speaks to it.
 */
export async function handleInbox(request: Request, options: HandleInboxOptions): Promise<Response> {
  const answer = new Headers({ 'cache-control': 'private, no-store' })
  let response: Response
  try {
    response = await answerTo(request, options, answer)
  } catch (error) {
    response = errorResponse(error, { ...TEXTS, ...options.texts }, { report: options.report })
  }
  for (const [name, value] of answer) response.headers.append(name, value)
  return response
}
