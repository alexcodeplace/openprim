import { ServerClient } from 'postmark'
import { checkApiKey } from '../api-key.js'
import { refuseFiles } from '../files.js'
import type { MailMessage, PlainMailMessage } from '../index.js'
import type { PostmarkOptions } from '../postmark.js'
import { toPostmarkError } from '../postmark-error.js'
import { toPostmarkMessage } from '../postmark-message.js'
import { invalidResponse } from '../request.js'
import { refused, sendBatch, type MailBatchResult } from './batch.js'

export type { MailBatchResult } from './batch.js'

/** Postmark has no idempotency keys. */
export type PostmarkBatchMessage<M extends MailMessage = PlainMailMessage> = M & { idempotencyKey?: never }

/** 500 emails or 50 MB per request; a longer list takes more requests. */
export function postmarkBatch<M extends MailMessage = PlainMailMessage>(serverToken: string, { messageStream, attachments }: Pick<PostmarkOptions<M>, 'messageStream' | 'attachments'> = {}) {
  checkApiKey(serverToken)
  const client = new ServerClient(serverToken)
  return {
    async send(messages: readonly PostmarkBatchMessage<M>[]): Promise<MailBatchResult[]> {
      return sendBatch(messages, {
        provider: 'postmark',
        most: 500,
        mostBytes: 50_000_000,
        toWire: (msg) => ({ ...toPostmarkMessage(msg, messageStream), ...(attachments ?? refuseFiles)(msg, 'postmark') }),
        send: async (piece) => {
          const answers = await client.sendEmailBatch(piece).catch((error: unknown) => { throw toPostmarkError(error) })
          if (!Array.isArray(answers) || answers.length !== piece.length) throw invalidResponse('postmark', false)
          return answers.map((answer): MailBatchResult => {
            if (answer?.ErrorCode) return refused('postmark', { code: answer.ErrorCode, message: answer.Message })
            if (typeof answer?.MessageID !== 'string') throw invalidResponse('postmark', false)
            return { ok: true, id: answer.MessageID, provider: 'postmark' }
          })
        },
      })
    },
  }
}
