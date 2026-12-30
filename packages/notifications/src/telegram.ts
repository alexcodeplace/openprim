import { isOutboundFetchError, outboundFetch, readBoundedText, remainingMs } from '@openprim/util/outbound-fetch'
import type { ChannelAdapter, ChannelResult, RenderedMessage } from './index.js'

/** One send's budget: the request and its answer. A provider that stays silent must not hold up the other channels. */
const TIMEOUT_MS = 10_000
const MAX_ANSWER_BYTES = 65_536
/** Telegram refuses a longer text. */
const MAX_TEXT = 4096

export type TelegramRecipient = {
  /** The number of a person, or of a group or channel (below zero), or the `@name` of a public channel. A person has to write to the bot first. */
  chatId: number | string
  /** A topic of a group that has topics. */
  topicId?: number
}

export type TelegramChannelOpts = {
  /** The token that @BotFather gave you. */
  botToken: string
  /** Shows a preview of the first link. Off by default, because Telegram opens the link for it, which can use up a link that works once. */
  linkPreview?: boolean
  /** The text of a message. By default the subject, and the body on the next line. */
  text?: (rendered: RenderedMessage) => string
  fetch?: typeof fetch
}

type TelegramAnswer = {
  ok?: boolean
  description?: string
  result?: { message_id?: number }
  parameters?: { retry_after?: number; migrate_to_chat_id?: number }
}

function subjectAndBody({ subject, body }: RenderedMessage): string {
  return [subject, body].filter(Boolean).join('\n')
}

/** Cuts at the limit, and never through the middle of an emoji's surrogate pair. */
function shorten(text: string): string {
  return text.length <= MAX_TEXT ? text : `${text.slice(0, MAX_TEXT - 1).replace(/[\uD800-\uDBFF]$/, '')}…`
}

function isChatId(value: unknown): value is number | string {
  return typeof value === 'number' ? Number.isSafeInteger(value) : typeof value === 'string' && value.trim() !== ''
}

function refusal(status: number, answer: TelegramAnswer | undefined): ChannelResult {
  const { description, parameters } = answer ?? {}
  const seconds = parameters?.retry_after
  const code =
    status === 429 ? 'rate_limited'
    : status === 401 || status === 404 ? 'invalid_credentials'
    : status === 403 || /chat not found/i.test(description ?? '') ? 'invalid_recipient'
    : undefined
  return {
    ok: false,
    error: {
      message: `telegram returned ${status}${description ? `: ${description}` : ''}`,
      retryable: status === 429 || status >= 500,
      ...(code && { code }),
      ...(typeof seconds === 'number' && { retryAfterMs: seconds * 1000 }),
    },
  }
}

/** Messages from your Telegram bot, as plain text: nothing in an event's data is read as formatting. */
export function telegramChannel(opts: TelegramChannelOpts): ChannelAdapter {
  const { botToken, linkPreview = false, text = subjectAndBody } = opts
  // The token is a part of the address, so anything else in it would lead to another one. The error doesn't quote it.
  if (typeof botToken !== 'string' || !/^\d+:[\w-]+$/.test(botToken)) throw new TypeError('botToken is not a Telegram bot token')

  async function sendTo(chatId: number | string, topicId: number | undefined, message: string, moved: boolean): Promise<ChannelResult> {
    const started = Date.now()
    const response = await outboundFetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        message_thread_id: topicId,
        text: message,
        link_preview_options: { is_disabled: !linkPreview },
      }),
    }, { fetch: opts.fetch, timeoutMs: TIMEOUT_MS })
    const answer = await readBoundedText(response, { maxBytes: MAX_ANSWER_BYTES, timeoutMs: remainingMs(started, TIMEOUT_MS) })
      .then((body) => (JSON.parse(body) ?? undefined) as TelegramAnswer | undefined)
      .catch(() => undefined)

    // A group gets a new number when it becomes a supergroup. Telegram names it each time the old one is used.
    const newChatId = answer?.parameters?.migrate_to_chat_id
    if (!response.ok && !moved && isChatId(newChatId)) return sendTo(newChatId, topicId, message, true)
    if (!response.ok || answer?.ok === false) return refusal(response.status, answer)
    // The message went out even when the answer can't be read. A failure here would send it again.
    const id = answer?.result?.message_id
    return id === undefined ? { ok: true } : { ok: true, id: String(id) }
  }

  return {
    channel: 'telegram',
    async send(rendered, recipient): Promise<ChannelResult> {
      const { chatId, topicId } = (recipient ?? {}) as Partial<TelegramRecipient>
      if (!isChatId(chatId)) {
        return { ok: false, error: { message: 'telegram needs a chatId', code: 'invalid_recipient', retryable: false } }
      }
      try {
        return await sendTo(chatId, topicId, shorten(text(rendered)), false)
      } catch (err) {
        return {
          ok: false,
          error: {
            message: err instanceof Error ? err.message : String(err),
            retryable: isOutboundFetchError(err) ? err.retryable : true,
          },
        }
      }
    },
  }
}
