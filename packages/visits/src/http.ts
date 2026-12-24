import { flag, maybe, refusal, shape, text } from '@openprim/util/calls'
import { errorResponse } from '@openprim/util/errors'
import { isOutboundFetchError, readBoundedText } from '@openprim/util/outbound-fetch'
import type { CountOptions, VisitCounter } from './counter.js'
import { isOurMark } from './mark.js'
import type { VisitReport } from './report.js'
import type { VisitsDb } from './schema.js'

const MAX_BYTES = 4096

const TEXTS = {
  INTERNAL: 'Something went wrong. Please try again.',
  METHOD_NOT_ALLOWED: 'This address only takes a POST.',
  INVALID_REQUEST: 'This is not a report of a visit.',
  VISIT_MARK_INVALID: 'This mark was not made by this site.',
  TOO_BIG: 'This is too much for a report of a visit.',
}

export interface VisitHandlerOptions extends Pick<CountOptions, 'waitUntil'> {
  counter: VisitCounter
  /** The same as for `markPage`. */
  secret: string
  /** Gives your database. It is only asked for a view that counts. */
  db(): VisitsDb
}

const reportShape = shape({ page: text, missed: maybe(text), key: text, arrived: flag, from: text })

async function readReport(request: Request): Promise<VisitReport> {
  try {
    return reportShape(JSON.parse(await readBoundedText(new Response(request.body), { maxBytes: MAX_BYTES })), '')
  } catch (error) {
    throw isOutboundFetchError(error) && error.code === 'too_large' ? refusal('TOO_BIG', 413) : refusal('INVALID_REQUEST', 400)
  }
}

/**
 * Takes what `reportVisit` of `@openprim/visits/browser` sends, and answers 204. A mark is no proof that somebody was there, and a real one
 * can be sent many times. So limit how often one visitor may ask, for example with `@openprim/util/rate-limit`.
 */
export function visitHandler({ counter, secret, db, waitUntil }: VisitHandlerOptions): (request: Request) => Promise<Response> {
  if (!secret) throw new TypeError('visitHandler needs a secret')
  return async (request) => {
    const headers = new Headers({ 'cache-control': 'no-store' })
    try {
      if (request.method !== 'POST') {
        headers.set('allow', 'POST')
        throw refusal('METHOD_NOT_ALLOWED', 405)
      }
      const report = await readReport(request)
      if (!await isOurMark(secret, report)) throw refusal('VISIT_MARK_INVALID', 400)
      counter.count(report, { db: db(), waitUntil })
      return new Response(null, { status: 204, headers })
    } catch (error) {
      return errorResponse(error, TEXTS, { answer: headers })
    }
  }
}
