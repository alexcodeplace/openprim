import { parsePayoutAmount } from '@openprim/billing/payouts'
import { outboundFetch, remainingMs } from '@openprim/util/outbound-fetch'
import type { InvoiceDocumentReader, InvoiceDocumentReadRequest } from '../documents/types.js'
import type { InvoiceDocumentResult } from '../types.js'
import type { MorningCredentials } from './types.js'
import { createMorningClient } from './client.js'
import { fail, isMorningDocumentReadError, type MorningDocumentReadErrorCode } from './read-errors.js'
import { boundedJsonText, sourceJson } from './read-wire.js'
export { MorningDocumentReadError, isMorningDocumentReadError } from './read-errors.js'
export type { MorningDocumentReadErrorCode } from './read-errors.js'

export interface MorningDocumentReaderOptions {
  baseUrl: string
  minorUnitDigits: Readonly<Record<string, number>>
  pageSize?: number
  maxPages?: number
  fetch?: typeof fetch
}
const typeCodes = { invoice: 305, receipt: 400, invoice_receipt: 320, credit_note: 330 } as const
const inputCode = 'MORNING_DOCUMENT_READ_INPUT'
function plain(value: unknown, code: MorningDocumentReadErrorCode = 'MORNING_DOCUMENT_READ_INVALID'): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail(code)
  return value as Record<string, unknown>
}
function text(value: unknown, max: number, code: MorningDocumentReadErrorCode = 'MORNING_DOCUMENT_READ_INVALID'): string {
  if (typeof value !== 'string' || !value || value.length > max || value.trim() !== value || /[\x00-\x1f\x7f\ud800-\udfff]/u.test(value)) fail(code)
  return value
}
function integer(value: unknown, min: number, max: number, code: MorningDocumentReadErrorCode = 'MORNING_DOCUMENT_READ_INVALID'): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) fail(code)
  return value
}
function uuid(value: unknown): string {
  const id = text(value, 36)
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)) fail()
  return id.toLowerCase()
}
function number(value: unknown): string {
  return typeof value === 'number' ? String(integer(value, 0, Number.MAX_SAFE_INTEGER)) : text(value, 200)
}
function original(value: InvoiceDocumentReadRequest, units: Readonly<Record<string, number>>): InvoiceDocumentReadRequest {
  const row = plain(value, inputCode), idempotencyKey = text(row.idempotencyKey, 200, inputCode)
  const currency = text(row.currency, 3, inputCode), documentType = row.documentType
  if (!/^[A-Z]{3}$/.test(currency) || !Object.hasOwn(units, currency) || typeof documentType !== 'string'
    || !Object.hasOwn(typeCodes, documentType) || typeof row.totalMinor !== 'bigint' || row.totalMinor < 0n
    || row.totalMinor > BigInt(Number.MAX_SAFE_INTEGER)) fail(inputCode)
  const requestedAt = row.requestedAt
  if (requestedAt !== undefined && !(requestedAt instanceof Date && Number.isFinite(requestedAt.getTime()))) fail(inputCode)
  return { idempotencyKey, currency, documentType: documentType as InvoiceDocumentReadRequest['documentType'], totalMinor: row.totalMinor,
    ...(requestedAt === undefined ? {} : { requestedAt: new Date(requestedAt) }) }
}
/** Morning dates a document in its own time zone, so the days before and after belong to the search. */
function daysAround(at: Date): { fromDate: string; toDate: string } {
  const day = (offset: number) => new Date(at.getTime() + offset * 86_400_000).toISOString().slice(0, 10)
  return { fromDate: day(-1), toDate: day(1) }
}
function checkedDocument(row: Record<string, unknown>, request: InvoiceDocumentReadRequest, digits: number): { id: string; number: string | null } {
  if (row.remarks !== request.idempotencyKey || row.type !== typeCodes[request.documentType] || row.currency !== request.currency) fail()
  let amount: bigint
  try { amount = parsePayoutAmount(text(row.amount, 23), digits) } catch { return fail() }
  if (amount !== request.totalMinor) fail()
  return { id: uuid(row.id), number: row.number === undefined ? null : number(row.number) }
}
function result(row: Record<string, unknown>, selected: { id: string; number: string | null }): InvoiceDocumentResult {
  const documentNumber = number(row.number)
  if (selected.number !== null && selected.number !== documentNumber) fail()
  const urls = typeof row.url === 'object' && row.url !== null ? plain(row.url) : null
  const documentUrl = text(urls ? urls.en ?? urls.origin ?? urls.he : row.url, 4096)
  let url: URL
  try { url = new URL(documentUrl) } catch { return fail() }
  if (url.protocol !== 'https:' || url.username || url.password) fail()
  return { documentId: selected.id, documentNumber, documentUrl }
}
/** Existing native invoice reconciliation consumes this source-only read; unknown never authorizes issuance. */
export function createMorningDocumentReader(value: MorningDocumentReaderOptions): InvoiceDocumentReader {
  const options = plain(value, inputCode)
  const base = text(options.baseUrl, 2048, inputCode)
  let url: URL
  try { url = new URL(base) } catch { return fail(inputCode) }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname === '/') fail(inputCode)
  const baseUrl = url.href.replace(/\/$/, '')
  const rawUnits = plain(options.minorUnitDigits, inputCode), keys = Object.keys(rawUnits)
  if (!keys.length || keys.length > 64) fail(inputCode)
  const units: Record<string, number> = {}
  for (const key of keys) {
    if (!/^[A-Z]{3}$/.test(key)) fail(inputCode)
    units[key] = integer(rawUnits[key], 0, 3, inputCode)
  }
  const pageSize = integer(options.pageSize ?? 50, 1, 100, inputCode), maxPages = integer(options.maxPages ?? 4, 1, 20, inputCode)
  const fetcher = value.fetch ?? globalThis.fetch
  if (typeof fetcher !== 'function') fail(inputCode)
  async function call(path: string, init: RequestInit, missing = false): Promise<string | null> {
    let response: Response
    // @openprim/util/outbound-fetch: redirect 'manual' (Workers refuse 'error'); a redirect, like any transport failure, is unavailable.
    const started = Date.now()
    try { response = await outboundFetch(baseUrl + path, { ...init, cache: 'no-store' }, { fetch: fetcher, timeoutMs: 15000 }) }
    catch { return fail('MORNING_DOCUMENT_READ_UNAVAILABLE') }
    if (response.redirected || !response.ok) {
      await response.body?.cancel().catch(() => undefined)
      if (!response.redirected && missing && response.status === 404) return null
      fail('MORNING_DOCUMENT_READ_UNAVAILABLE')
    }
    return boundedJsonText(response, remainingMs(started, 15000))
  }
  const tokenClient = createMorningClient({ baseUrl, fetch: async (input, init) => {
    if (String(input) !== baseUrl + '/account/token' || init?.method !== 'POST') fail(inputCode)
    const body = await call('/account/token', init)
    sourceJson(body!)
    return new Response(body, { headers: { 'content-type': 'application/json' } })
  } })
  return { async read(credentialsValue, requestValue) {
    const captured = plain(credentialsValue, inputCode)
    const credentials: MorningCredentials = { apiUser: text(captured.apiUser, 512, inputCode), apiPass: text(captured.apiPass, 4096, inputCode) }
    const request = original(requestValue, units), digits = units[request.currency]!
    let token: string
    try { token = text(await tokenClient.exchangeToken(credentials), 8192) }
    catch { return fail('MORNING_DOCUMENT_READ_UNAVAILABLE') }
    const headers = { 'content-type': 'application/json', accept: 'application/json', authorization: 'Bearer ' + token }
    async function search(filter: Record<string, string>): Promise<{ id: string; number: string | null } | null> {
      let total: number | null = null, pages: number | null = null, selected: { id: string; number: string | null } | null = null
      const seen = new Set<string>()
      for (let page = 1; page <= maxPages; page++) {
        const raw = await call('/documents/search', { method: 'POST', headers,
          body: JSON.stringify({ page, pageSize, ...filter, type: [typeCodes[request.documentType]] }) })
        const envelope = plain(sourceJson(raw!))
        const count = integer(envelope.total, 0, Number.MAX_SAFE_INTEGER), pageCount = integer(envelope.pages, 0, Number.MAX_SAFE_INTEGER)
        if (integer(envelope.page, 1, maxPages) !== page || integer(envelope.pageSize, 1, 100) !== pageSize) fail()
        if (total !== null && (total !== count || pages !== pageCount)) fail('MORNING_DOCUMENT_READ_AMBIGUOUS')
        total = count; pages = pageCount
        if (count === 0) {
          if (page !== 1 || pageCount > 1 || envelope.from !== 0 || envelope.to !== 0 || !Array.isArray(envelope.items) || envelope.items.length) fail()
          return null
        }
        if (pageCount !== Math.ceil(count / pageSize) || page > pageCount || envelope.from !== (page - 1) * pageSize + 1
          || envelope.to !== Math.min(page * pageSize, count) || !Array.isArray(envelope.items)
          || envelope.items.length !== Math.min(pageSize, count - (page - 1) * pageSize)) fail()
        for (const item of envelope.items) {
          const row = plain(item), id = uuid(row.id)
          if (seen.has(id)) fail('MORNING_DOCUMENT_READ_AMBIGUOUS')
          seen.add(id)
          if (row.remarks !== request.idempotencyKey) continue
          const candidate = checkedDocument(row, request, digits)
          if (selected !== null) fail('MORNING_DOCUMENT_READ_AMBIGUOUS')
          selected = candidate
        }
        if (pageCount > maxPages) return null
        if (page === pageCount) break
      }
      return selected
    }
    // Earlier versions made the key the description of a document. Now only its remarks have it, and Morning can't search for those.
    const selected = await search({ description: request.idempotencyKey })
      ?? (request.requestedAt ? await search(daysAround(request.requestedAt)) : null)
    if (!selected) return { status: 'unknown' }
    const raw = await call('/documents/' + selected.id, { method: 'GET', headers }, true)
    if (raw === null) return { status: 'unknown' }
    const fresh = plain(sourceJson(raw)), current = checkedDocument(fresh, request, digits)
    if (current.id !== selected.id) fail()
    return { status: 'found', ...request, result: result(fresh, selected) }
  } }
}
