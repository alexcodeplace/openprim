import { MailProviderError, MailValidationError, type MailMessage, type MailResult } from '../index.js'
import { checkMessage } from '../request.js'

/** What became of one message: the provider has it, or why it doesn't. */
export type MailBatchResult = ({ ok: true } & MailResult) | { ok: false; error: MailValidationError | MailProviderError }

export type BatchRules<M extends MailMessage, Wire> = {
  provider: string
  /** The most messages and bytes in one request. */
  most: number
  mostBytes: number
  toWire: (msg: M) => Wire
  /** Sends one request, and answers for each of its messages in their order. */
  send: (piece: Wire[], number: number) => Promise<MailBatchResult[]>
}

function atMessage(error: unknown, at: string): MailValidationError {
  return error instanceof MailValidationError
    ? new MailValidationError(`${at}: ${error.message}`, error.field === 'message' || !error.field ? at : `${at}.${error.field}`)
    : new MailValidationError(`${at}: invalid message`, at)
}

/**
 * Sends the messages that are right, in as many requests as the provider needs, one after the other. The results are in the
 * order of the messages. A request that fails doesn't throw, because the IDs of the ones before it would be lost. After too
 * many requests the rest stays here, with the same error as the ones that were refused for it.
 */
export async function sendBatch<M extends MailMessage, Wire>(messages: readonly M[], rules: BatchRules<M, Wire>): Promise<MailBatchResult[]> {
  if (!Array.isArray(messages)) throw new MailValidationError('messages is not a list', 'messages')
  const results = new Array<MailBatchResult>(messages.length)
  const pieces: { wire: Wire[]; places: number[]; bytes: number }[] = []
  for (let place = 0; place < messages.length; place++) {
    try {
      const msg = messages[place] as M
      checkMessage(msg)
      if (msg.idempotencyKey !== undefined) throw new MailValidationError('a message in a batch has no idempotencyKey of its own', 'idempotencyKey')
      const wire = rules.toWire(msg)
      const bytes = new TextEncoder().encode(JSON.stringify(wire)).length + 1 // and a comma
      let piece = pieces.at(-1)
      if (!piece || piece.wire.length >= rules.most || piece.bytes + bytes > rules.mostBytes) {
        piece = { wire: [], places: [], bytes: 1 }
        pieces.push(piece)
      }
      piece.wire.push(wire)
      piece.places.push(place)
      piece.bytes += bytes
    } catch (error) {
      results[place] = { ok: false, error: atMessage(error, `messages[${place}]`) }
    }
  }
  let busy: MailProviderError | undefined
  for (const [number, { wire, places }] of pieces.entries()) {
    let answers: MailBatchResult[]
    try {
      if (busy) throw busy
      answers = await rules.send(wire, number)
    } catch (reason) {
      const error = reason instanceof MailProviderError ? reason : new MailProviderError(`${rules.provider} request failed`, rules.provider, false, reason)
      const { status, statusCode = status } = (error.cause ?? {}) as { status?: unknown; statusCode?: unknown }
      if (statusCode === 429) busy = error
      answers = wire.map(() => ({ ok: false, error }))
    }
    places.forEach((place, index) => { results[place] = answers[index]! })
  }
  return results
}

export function refused(provider: string, cause?: unknown): MailBatchResult {
  return { ok: false, error: new MailProviderError(`${provider} refused this email`, provider, false, cause) }
}
