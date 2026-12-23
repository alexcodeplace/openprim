import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { issueInvoice } from '../index.js'
import { createDocumentSpec, createReceiptDocumentSpec, createTestDb } from '../test-fixture.js'
import { MorningProvider, type MorningCredentials } from './index.js'

function createCredentials(): MorningCredentials {
  return {
    apiUser: 'api-user@example.test',
    apiPass: 'super-secret',
  }
}

describe('invoicing/morning', () => {
  let fixture: Awaited<ReturnType<typeof createTestDb>>
  let db: Awaited<ReturnType<typeof createTestDb>>['db']
  beforeAll(async () => { fixture = await createTestDb(); db = fixture.db })
  beforeEach(async () => { await db.execute(sql`TRUNCATE TABLE invoice_document`) })
  afterAll(async () => { await fixture?.close() })

  it('exchanges a token first and uses the bearer token on the create-document call', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: 'token-abc' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: 'doc-1',
            docNum: 'INV-1',
            url: 'https://morning.test/docs/doc-1',
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      )
    const provider = new MorningProvider({
      fetch: fetchImpl,
      baseUrl: 'https://morning.test/api/v1',
    })

    await provider.issue(createCredentials(), createDocumentSpec('morning-bearer'))

    expect(fetchImpl).toHaveBeenCalledTimes(2)

    const tokenCall = fetchImpl.mock.calls[0]
    expect(tokenCall).toBeDefined()
    const tokenUrl = tokenCall?.[0]
    const tokenInit = tokenCall?.[1]
    expect(tokenUrl).toBe('https://morning.test/api/v1/account/token')
    expect(tokenInit).toMatchObject({
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
    })
    expect(JSON.parse(String(tokenInit?.body))).toEqual({ id: 'api-user@example.test', secret: 'super-secret' })

    const documentCall = fetchImpl.mock.calls[1]
    expect(documentCall).toBeDefined()
    const docUrl = documentCall?.[0]
    const docInit = documentCall?.[1]
    expect(docUrl).toBe('https://morning.test/api/v1/documents')
    expect(docInit?.headers).toMatchObject({
      Authorization: 'Bearer token-abc',
      'Content-Type': 'application/json',
      Accept: 'application/json',
    })
    expect(JSON.parse(String(docInit?.body))).toEqual({
      type: 305,
      lang: 'en',
      remarks: 'morning-bearer',
      currency: 'USD',
      vatType: 0,
      client: {
        name: 'Jane Buyer',
        emails: ['jane@example.test'],
        taxId: 'TAX-123',
        add: false,
      },
      income: [
        {
          description: 'Plugin backend core invoice',
          quantity: 2,
          price: 25,
          currency: 'USD',
          vatType: 0,
          vatRate: 0.18,
        },
      ],
    })
    expect(JSON.parse(String(docInit?.body))).not.toHaveProperty('payment')
  })

  it('uses the document language override', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: 'token-lang' })))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'doc-lang', number: 1, url: 'https://morning.test/doc-lang' })),
      )
    const provider = new MorningProvider({ fetch: fetchImpl, baseUrl: 'https://morning.test/api/v1' })

    await provider.issue(createCredentials(), {
      ...createDocumentSpec('morning-lang'),
      lang: 'he',
    })

    const body = JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body)) as Record<string, unknown>
    expect(body.lang).toBe('he')
  })

  it('maps a successful Morning response to the invoicing document result', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ token: 'token-xyz' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            doc_id: 77,
            doc_number: 9001,
            url: { en: 'https://morning.test/docs/77.pdf' },
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        ),
      )
    const provider = new MorningProvider({
      fetch: fetchImpl,
      baseUrl: 'https://morning.test/api/v1',
    })

    const result = await provider.issue(createCredentials(), createDocumentSpec('morning-success'))

    expect(result).toEqual({
      documentId: '77',
      documentNumber: '9001',
      documentUrl: 'https://morning.test/docs/77.pdf',
    })
  })

  it('maps the legal serial from number before legacy fallbacks', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: 'token-number' })))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({
          id: '42b1f4da-c3ca-4ad4-a722-700c19540b1c',
          number: 9001,
          documentNumber: 'legacy-number',
          url: 'https://morning.test/docs/9001',
        })),
      )
    const provider = new MorningProvider({ fetch: fetchImpl, baseUrl: 'https://morning.test/api/v1' })

    const result = await provider.issue(createCredentials(), createDocumentSpec('morning-number'))

    expect(result.documentId).toBe('42b1f4da-c3ca-4ad4-a722-700c19540b1c')
    expect(result.documentNumber).toBe('9001')
  })

  it('falls back to the origin URL when the English URL is missing', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: 'token-origin' })))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({
          id: 'doc-origin',
          number: 12,
          url: { origin: 'https://morning.test/docs/origin', he: 'https://morning.test/docs/he' },
        })),
      )
    const provider = new MorningProvider({ fetch: fetchImpl, baseUrl: 'https://morning.test/api/v1' })

    const result = await provider.issue(createCredentials(), createDocumentSpec('morning-origin'))

    expect(result.documentUrl).toBe('https://morning.test/docs/origin')
  })

  it('falls back past an empty English URL to a valid origin URL', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: 'token-empty-en' })))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({
          id: 'doc-empty-en',
          number: 13,
          url: { en: '', origin: 'https://morning.test/docs/origin-13' },
        })),
      )
    const provider = new MorningProvider({ fetch: fetchImpl, baseUrl: 'https://morning.test/api/v1' })

    const result = await provider.issue(createCredentials(), createDocumentSpec('morning-empty-en'))

    expect(result.documentUrl).toBe('https://morning.test/docs/origin-13')
  })

  it('rejects unsafe bigint amounts before making network calls', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const provider = new MorningProvider({ fetch: fetchImpl })
    const spec = createDocumentSpec('morning-unsafe-money')
    spec.lineItems[0]!.unitAmountMinor = BigInt(Number.MAX_SAFE_INTEGER) + 1n

    await expect(provider.issue(createCredentials(), spec)).rejects.toEqual({
      code: 'PROVIDER_REJECTED',
      issued: 'no',
      message: 'Morning document amount exceeds Number.MAX_SAFE_INTEGER minor units',
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('rejects unsafe negative bigint amounts before making network calls', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const provider = new MorningProvider({ fetch: fetchImpl })
    const spec = createDocumentSpec('morning-unsafe-negative-money')
    spec.lineItems[0]!.unitAmountMinor = -(BigInt(Number.MAX_SAFE_INTEGER) + 1n)

    await expect(provider.issue(createCredentials(), spec)).rejects.toEqual({
      code: 'PROVIDER_REJECTED',
      issued: 'no',
      message: 'Morning document amount exceeds Number.MAX_SAFE_INTEGER minor units',
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('issues a receipt with mapped bank-transfer payment evidence', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: 'receipt-token' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'receipt-id', number: 42 })))
    const provider = new MorningProvider({ fetch: fetchImpl, baseUrl: 'https://morning.test/api/v1' })

    await provider.issue(createCredentials(), createReceiptDocumentSpec('morning-receipt'))

    const body = JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body)) as Record<string, unknown>
    expect(body.type).toBe(400)
    expect(body.payment).toEqual([
      {
        type: 4,
        price: 50,
        currency: 'USD',
        date: '2026-09-04',
        bankName: 'Example Bank',
        bankBranch: '123',
        bankAccount: '456789',
      },
    ])
  })

  it('rejects a direct receipt issue without payments before any fetch', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const provider = new MorningProvider({ fetch: fetchImpl })

    await expect(
      provider.issue(createCredentials(), { ...createDocumentSpec('morning-missing-payments'), docType: 'receipt' }),
    ).rejects.toMatchObject({ code: 'PAYMENT_EVIDENCE_REQUIRED', issued: 'no' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('returns a typed error when Morning rejects the create-document request', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ accessToken: 'token-error' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'document rejected' } }), {
          status: 422,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
    const provider = new MorningProvider({
      fetch: fetchImpl,
      baseUrl: 'https://morning.test/api/v1',
    })

    const result = await issueInvoice(
      db,
      provider,
      createCredentials(),
      createDocumentSpec('morning-api-error'),
    )

    expect(result).toEqual({
      ok: false,
      error: {
        code: 'PROVIDER_REJECTED',
        issued: 'no',
        message: 'Morning create-document failed: document rejected',
      },
    })
  })

  it('tags token-exchange network failures as definitively not issued', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error('auth offline'))
    const provider = new MorningProvider({ fetch: fetchImpl, baseUrl: 'https://morning.test/api/v1' })

    await expect(
      provider.issue(createCredentials(), createDocumentSpec('morning-token-network')),
    ).rejects.toEqual({
      code: 'PROVIDER_UNAVAILABLE',
      issued: 'no',
      message: 'Morning authentication failed: auth offline',
    })
  })

  it('tags create-document 5xx failures as issuance-unknown', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: 'token-5xx' })))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
    const provider = new MorningProvider({ fetch: fetchImpl, baseUrl: 'https://morning.test/api/v1' })

    await expect(
      provider.issue(createCredentials(), createDocumentSpec('morning-create-5xx')),
    ).rejects.toEqual({
      code: 'PROVIDER_UNAVAILABLE',
      issued: 'unknown',
      message: 'Morning create-document failed: HTTP 503',
    })
  })

  it('tags malformed create-document 2xx responses as issuance-unknown', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: 'token-malformed' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ number: 17 })))
    const provider = new MorningProvider({ fetch: fetchImpl, baseUrl: 'https://morning.test/api/v1' })

    await expect(
      provider.issue(createCredentials(), createDocumentSpec('morning-create-malformed')),
    ).rejects.toEqual({
      code: 'PROVIDER_REJECTED',
      issued: 'unknown',
      message: 'Morning create-document failed: missing document id',
    })
  })

  it('enforces the Morning credential shape before making network calls', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const provider = new MorningProvider({
      fetch: fetchImpl,
      baseUrl: 'https://morning.test/api/v1',
    })

    await expect(
      provider.issue(
        {
          apiUser: '',
          apiPass: 'secret',
        },
        createDocumentSpec('morning-invalid-creds'),
      ),
    ).rejects.toEqual({
      code: 'CREDENTIAL_INVALID',
      issued: 'no',
      message: 'Morning credentials must include non-empty apiUser and apiPass',
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('keeps an ambiguous create-document network failure claimed so retry does not call Morning again', async () => {
    const spec = createDocumentSpec('morning-ambiguous-network')
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: 'token-network' })))
      .mockRejectedValueOnce(new Error('socket closed'))
    const provider = new MorningProvider({ fetch: fetchImpl, baseUrl: 'https://morning.test/api/v1' })

    const first = await issueInvoice(db, provider, createCredentials(), spec)
    const second = await issueInvoice(db, provider, createCredentials(), spec)

    expect(first).toEqual({
      ok: false,
      error: {
        code: 'PROVIDER_UNAVAILABLE',
        issued: 'unknown',
        message: 'Morning create-document failed: socket closed',
      },
    })
    expect(second).toEqual({
      ok: false,
      error: { code: 'PROVIDER_REJECTED', message: 'concurrent invoice issuance in progress' },
    })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  }, 10_000)

  it('releases a definitive create-document rejection so retry calls Morning again', async () => {
    const spec = createDocumentSpec('morning-definitive-rejection')
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: 'token-reject' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'invalid document' }), { status: 422 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: 'token-retry' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'doc-retry', number: 42 })))
    const provider = new MorningProvider({ fetch: fetchImpl, baseUrl: 'https://morning.test/api/v1' })

    const first = await issueInvoice(db, provider, createCredentials(), spec)
    const second = await issueInvoice(db, provider, createCredentials(), spec)

    expect(first).toMatchObject({ ok: false, error: { issued: 'no' } })
    expect(second).toEqual({
      ok: true,
      result: { documentId: 'doc-retry', documentNumber: '42', documentUrl: '' },
    })
    expect(fetchImpl).toHaveBeenCalledTimes(4)
  })
})
