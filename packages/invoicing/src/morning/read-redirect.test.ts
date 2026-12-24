// Morning reads go out through @openprim/util/outbound-fetch with redirect 'manual' (Workers refuse 'error'): a redirect
// answer is "unavailable" and its Location is never requested with the issuer's credentials or bearer token.
import { describe, expect, it, vi } from 'vitest'
import { morningReader } from './read.js'

const baseUrl = 'https://sandbox.d.greeninvoice.co.il/api/v1'
const credentials = { apiUser: 'actual-issuer-id', apiPass: 'private-issuer-secret' }
const request = { idempotencyKey: 'invoice-document:11111111-1111-4111-8111-111111111111', documentType: 'invoice_receipt' as const, currency: 'USD', totalMinor: 1210n }

describe('Morning reader redirect answers', () => {
  it.each([301, 302, 303, 307, 308])('a %s answer is unavailable, sent with redirect manual and never followed', async status => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response(null, { status, headers: { location: 'https://redirect-target.invalid/' } }))
    const reader = morningReader({ baseUrl, minorUnitDigits: { USD: 2 }, fetch: fetcher })
    await expect(reader.read(credentials, request)).rejects.toMatchObject({ name: 'MorningDocumentReadError', code: 'MORNING_DOCUMENT_READ_UNAVAILABLE' })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ redirect: 'manual', cache: 'no-store' })
  })
})
