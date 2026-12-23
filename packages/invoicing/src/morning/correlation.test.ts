import { describe, expect, it, vi } from 'vitest'
import { createMorningClient } from './client.js'

describe('a redirect as the answer of Morning', () => {
  it.each([301, 302, 303, 307, 308])('is an error with %s, and is not followed', async status => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status, headers: { location: 'https://redirect-target.invalid/' } }))
    const client = createMorningClient({ baseUrl: 'https://sandbox.d.greeninvoice.co.il/api/v1', fetch: fetcher })
    await expect(client.exchangeToken({ apiUser: 'issuer', apiPass: 'secret' })).rejects.toMatchObject({ code: 'CREDENTIAL_INVALID', issued: 'no' })
    // Nobody knows whether the document was made, so it is not made again.
    await expect(client.createDocument('bearer', { idempotencyKey: 'key', docType: 'invoice', currency: 'USD', customer: { name: 'Buyer' },
      lineItems: [{ description: 'Goods', quantity: 1, unitAmountMinor: 1210n, taxTreatment: 'inclusive', vatRateBasisPoints: 1000 }] }))
      .rejects.toMatchObject({ issued: 'unknown' })
    expect(fetcher.mock.calls.map(([, init]) => init?.redirect)).toEqual(['manual', 'manual'])
  })
})

describe('the key of a Morning document', () => {
  it('is in its remarks and not in its description', async () => {
    const key = 'invoice-document:11111111-1111-4111-8111-111111111111'
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      expect(String(url)).toBe('https://sandbox.d.greeninvoice.co.il/api/v1/documents')
      expect(init?.method).toBe('POST')
      const input = JSON.parse(String(init?.body))
      expect(input).not.toHaveProperty('description')
      expect(input).toMatchObject({ type: 305, remarks: key, currency: 'USD', lang: 'en', vatType: 0,
        income: [{ description: 'Original native goods', quantity: 1, price: 12.1, currency: 'USD', vatType: 1, vatRate: 0.1 }],
        client: { name: 'Original buyer', add: false } })
      return new Response(JSON.stringify({ id: '22222222-2222-4222-8222-222222222222', number: 1001, url: { en: 'https://documents.example/original.pdf' } }),
        { headers: { 'content-type': 'application/json' } })
    })
    const client = createMorningClient({ baseUrl: 'https://sandbox.d.greeninvoice.co.il/api/v1', fetch: fetcher })
    const result = await client.createDocument('native-bearer', { idempotencyKey: key, docType: 'invoice', lang: 'en', currency: 'USD', customer: { name: 'Original buyer' },
      lineItems: [{ description: 'Original native goods', quantity: 1, unitAmountMinor: 1210n, taxTreatment: 'inclusive', vatRateBasisPoints: 1000 }] })
    expect(result.documentId).toBe('22222222-2222-4222-8222-222222222222')
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})
