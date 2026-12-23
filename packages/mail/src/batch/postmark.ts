import { ServerClient } from 'postmark'
import { refuseFiles } from '../files.js'
import { MailProviderError, type MailMessage, type PlainMailMessage } from '../index.js'
import type { PostmarkAdapterConfig } from '../postmark.js'
import { toPostmarkMessage } from '../postmark-message.js'
import { invalidResponse } from '../request.js'
import { refused, sendBatch, type MailBatchResult } from './batch.js'

export type { MailBatchResult } from './batch.js'

/** Postmark has no idempotency keys. */
export type PostmarkBatchMessage<M extends MailMessage = PlainMailMessage> = M & { idempotencyKey?: never }

/** 500 emails or 50 MB per request; a longer list takes more requests. */
export function makePostmarkBatch<M extends MailMessage = PlainMailMessage>({ serverToken, attachments }: PostmarkAdapterConfig<M>) {
  const client = new ServerClient(serverToken)
  return {
    async send(messages: readonly PostmarkBatchMessage<M>[]): Promise<MailBatchResult[]> {
      return sendBatch(messages, {
        provider: 'postmark',
        most: 500,
        mostBytes: 50_000_000,
        toWire: (msg) => ({ ...toPostmarkMessage(msg), ...(attachments ?? refuseFiles)(msg, 'postmark') }),
        send: async (piece) => {
          let answers
          try {
            answers = await client.sendEmailBatch(piece)
          } catch (error) {
            // Postmark's own words can quote an address, so only the numbers go on. Without a status there was no answer.
            const { statusCode, code } = error as { statusCode?: number; code?: number }
            const retryable = !statusCode || statusCode === 429 || statusCode >= 500
            throw new MailProviderError('postmark request failed', 'postmark', retryable, statusCode ? { status: statusCode, code } : undefined)
          }
          if (!Array.isArray(answers) || answers.length !== piece.length) throw invalidResponse('postmark')
          return answers.map((answer): MailBatchResult => {
            if (answer?.ErrorCode) return refused('postmark', { code: answer.ErrorCode })
            if (typeof answer?.MessageID !== 'string') throw invalidResponse('postmark')
            return { ok: true, id: answer.MessageID, provider: 'postmark' }
          })
        },
      })
    },
  }
}
