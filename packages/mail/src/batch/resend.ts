import { MailValidationError, type MailMessage } from '../index.js'
import { checkApiKey, invalidResponse, isId, request } from '../request.js'
import { toResendPayload } from '../resend-payload.js'
import { refused, sendBatch, type MailBatchResult } from './batch.js'

export type { MailBatchResult } from './batch.js'

/** Resend takes no attachments in a batch, and one idempotency key for the whole request. */
export type ResendBatchMessage = MailMessage & { attachments?: never; idempotencyKey?: never }

export type ResendBatchOptions = {
  /** Send the same list with the same key again, and Resend skips what it already has. It remembers a key for 24 hours. Up to 240 characters. */
  idempotencyKey?: string
}

/** Resend lists the IDs of the emails it took, and the places of the ones it refused. An answer that doesn't add up is not guessed at. */
function readAnswer(answer: unknown, count: number): MailBatchResult[] {
  const { data, errors = [] } = (answer ?? {}) as { data?: { id?: unknown }[]; errors?: { index?: unknown; message?: unknown }[] }
  if (!Array.isArray(data) || !Array.isArray(errors)) throw invalidResponse('resend')
  const places = new Map(errors.map((error) => [error?.index, error?.message] as const))
  const known = [...places.keys()].every((place) => Number.isInteger(place) && (place as number) >= 0 && (place as number) < count)
  const keepsPlaces = data.length === count
  if (!known || places.size !== errors.length || (!keepsPlaces && data.length !== count - errors.length)) throw invalidResponse('resend')
  let next = 0
  return Array.from({ length: count }, (_, place): MailBatchResult => {
    if (places.has(place)) return refused('resend', { message: places.get(place) })
    const id = data[keepsPlaces ? place : next++]?.id
    if (!isId(id)) throw invalidResponse('resend')
    return { ok: true, id, provider: 'resend' }
  })
}

/** 100 emails per request; a longer list takes more requests. */
export function makeResendBatch({ apiKey, fetchImpl }: { apiKey: string; fetchImpl?: typeof fetch }) {
  checkApiKey('resend', apiKey)
  return {
    async send(messages: readonly ResendBatchMessage[], { idempotencyKey }: ResendBatchOptions = {}): Promise<MailBatchResult[]> {
      if (idempotencyKey !== undefined && !(typeof idempotencyKey === 'string' && /^[\x21-\x7e]{1,240}$/.test(idempotencyKey))) {
        throw new MailValidationError('invalid idempotencyKey', 'idempotencyKey')
      }
      return sendBatch(messages, {
        provider: 'resend',
        most: 100,
        mostBytes: Infinity,
        toWire: (msg) => {
          const files = (msg as { attachments?: unknown[] }).attachments
          if (files && files.length !== 0) throw new MailValidationError('resend takes no attachments in a batch', 'attachments')
          return toResendPayload(msg)
        },
        send: async (piece, number) => readAnswer(await request('resend', 'https://api.resend.com/emails/batch', {
          method: 'POST',
          headers: {
            authorization: `Bearer ${apiKey}`,
            // Resend then sends the emails that are right, and says which ones aren't. Without it one mistake stops all 100.
            'x-batch-validation': 'permissive',
            ...(idempotencyKey === undefined ? {} : { 'Idempotency-Key': number === 0 ? idempotencyKey : `${idempotencyKey}/${number + 1}` }),
          },
          body: piece,
        }, fetchImpl), piece.length),
      })
    },
  }
}
