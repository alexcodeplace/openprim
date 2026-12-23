import { describe, expect, it, vi } from 'vitest'
import type { InvoiceDocumentReadRequest } from '../documents/types.js'
import { createMorningDocumentReader, MorningDocumentReadError, isMorningDocumentReadError } from './read.js'

const key = 'invoice-document:11111111-1111-4111-8111-111111111111'
const id = '22222222-2222-4222-8222-222222222222'
const other = '33333333-3333-4333-8333-333333333333'
const baseUrl = 'https://sandbox.d.greeninvoice.co.il/api/v1'
const credentials = { apiUser: 'actual-issuer-id', apiPass: 'private-issuer-secret' }
const request = (): InvoiceDocumentReadRequest => ({ idempotencyKey: key, documentType: 'invoice_receipt', currency: 'USD', totalMinor: 1210n })
const document = (overrides: Record<string, unknown> = {}) => ({ id, type: 320, remarks: key, description: key, currency: 'USD', amount: '12.10',
  number: '1001', url: { en: 'https://documents.example/original.pdf' }, ...overrides })
const page = (items: unknown[] = [document()], overrides: Record<string, unknown> = {}) => ({ total: items.length, pages: items.length ? 1 : 0,
  page: 1, pageSize: 50, from: items.length ? 1 : 0, to: items.length, items, ...overrides })
function json(value: unknown, status = 200) { return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } }) }
function fixture(search: unknown = page(), fresh: unknown = document()) {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
    const path = String(input)
    expect(init).toMatchObject({ redirect: 'manual', cache: 'no-store' })
    expect(init?.signal).toBeInstanceOf(AbortSignal)
    if (path === baseUrl + '/account/token') {
      expect(init?.method).toBe('POST'); expect(JSON.parse(String(init?.body))).toEqual({ id: credentials.apiUser, secret: credentials.apiPass })
      return json({ token: 'private-native-bearer' })
    }
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer private-native-bearer')
    if (path === baseUrl + '/documents/search') {
      expect(init?.method).toBe('POST')
      expect(JSON.parse(String(init?.body))).toMatchObject({ page: 1, pageSize: 50, description: key, type: [320] })
      return json(search)
    }
    expect(path).toBe(baseUrl + '/documents/' + id); expect(init?.method).toBe('GET'); expect(init?.body).toBeUndefined()
    return json(fresh)
  })
  return { fetcher, reader: createMorningDocumentReader({ baseUrl, minorUnitDigits: { USD: 2, EUR: 2 }, fetch: fetcher }) }
}
const expectCode = async (operation: Promise<unknown>, code: string) => expect(operation).rejects.toMatchObject({ name: 'MorningDocumentReadError', code, message: code })

describe('original-only Morning document reader', () => {
  it('reads searchable original correlation and always retrieves fresh exact source without issuing a document', async () => {
    const f = fixture()
    expect(await f.reader.read(credentials, request())).toEqual({ ...request(), status: 'found', result: {
      documentId: id, documentNumber: '1001', documentUrl: 'https://documents.example/original.pdf' } })
    expect(f.fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      [baseUrl + '/account/token', 'POST'], [baseUrl + '/documents/search', 'POST'], [baseUrl + '/documents/' + id, 'GET'],
    ])
  })
  it('keeps empty, incomplete bounded and unmatched historical sources unknown with zero create or candidate GET', async () => {
    for (const search of [page([]), page([document({ remarks: 'another-original' })]), page(Array.from({ length: 50 }, (_, index) => index === 0 ? document() : document({ id: '33333333-3333-4333-8333-' + String(index).padStart(12, '0'), remarks: 'unrelated-' + index })), { total: 251, pages: 6 })]) {
      const f = fixture(search)
      expect(await f.reader.read(credentials, request())).toEqual({ status: 'unknown' })
      expect(f.fetcher.mock.calls.some(([url]) => String(url) === baseUrl + '/documents/' + id)).toBe(false)
      expect(f.fetcher.mock.calls.some(([url]) => String(url) === baseUrl + '/documents')).toBe(false)
    }
  })
  it.each([{ currency: 'EUR' }, { type: 330 }, { amount: '12.11' }, { amount: '-12.10' }, { amount: '1.21e1' }, { amount: '12.1001' }])(
    'refuses contradictory original matching search %j', async overrides => {
      const f = fixture(page([document(overrides)]))
      await expectCode(f.reader.read(credentials, request()), 'MORNING_DOCUMENT_READ_INVALID')
      expect(f.fetcher).toHaveBeenCalledTimes(2)
    })
  it.each([{ currency: 'EUR' }, { type: 330 }, { amount: '12.11' }, { remarks: 'another-original' }, { id: other },
    { number: '1002' }, { url: { en: 'http://documents.example/file' } }, { url: { en: 'https://username:private@documents.example/file' } }, { url: {} }])(
    'refuses changed or unsafe fresh source %j', async overrides => {
      const f = fixture(page(), document(overrides))
      await expectCode(f.reader.read(credentials, request()), 'MORNING_DOCUMENT_READ_INVALID')
      expect(f.fetcher).toHaveBeenCalledTimes(3)
    })
  it('refuses duplicate original candidates and repeated provider identities rather than picking first', async () => {
    for (const search of [page([document(), document({ id: other })]), page([document(), document()])]) {
      const f = fixture(search)
      await expectCode(f.reader.read(credentials, request()), 'MORNING_DOCUMENT_READ_AMBIGUOUS')
      expect(f.fetcher).toHaveBeenCalledTimes(2)
    }
  })
  it('reads the complete bounded page set before choosing an original and refuses page drift', async () => {
    let drift = false
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      if (String(input).endsWith('/account/token')) return json({ token: 'token' })
      if (String(input).endsWith('/documents/search')) {
        const query = JSON.parse(String(init?.body)) as { page: number; pageSize: number }
        expect(query.pageSize).toBe(1)
        return json(page([query.page === 1 ? document({ id: other, remarks: 'different-key' }) : document()],
          { page: query.page, pageSize: 1, total: drift && query.page === 2 ? 3 : 2, pages: drift && query.page === 2 ? 3 : 2,
            from: query.page, to: query.page }))
      }
      expect(String(input)).toBe(baseUrl + '/documents/' + id); return json(document())
    })
    const reader = createMorningDocumentReader({ baseUrl, minorUnitDigits: { USD: 2 }, pageSize: 1, maxPages: 2, fetch: fetcher })
    expect((await reader.read(credentials, request())).status).toBe('found')
    expect(fetcher).toHaveBeenCalledTimes(4)
    drift = true; fetcher.mockClear()
    await expectCode(reader.read(credentials, request()), 'MORNING_DOCUMENT_READ_AMBIGUOUS')
    expect(fetcher).toHaveBeenCalledTimes(3)
  })
  it('preserves numeric amount lexemes instead of accepting IEEE rounding or caller locale defaults', async () => {
    for (const [currency, digits, amount, minor, accepted] of [
      ['USD', 2, '90071992547409.91', 9007199254740991n, true],
      ['USD', 2, '90071992547409.905', 9007199254740990n, false],
      ['JPY', 0, '1210', 1210n, true], ['KWD', 3, '1.210', 1210n, true], ['USD', 2, '0', 0n, true],
    ] as const) {
      const rawDoc = JSON.stringify(document({ currency, amount })).replace('"amount":"' + amount + '"', '"amount":' + amount)
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async url => {
        if (String(url).endsWith('/account/token')) return json({ token: 'token' })
        return new Response(String(url).endsWith('/documents/search')
          ? JSON.stringify(page([])).replace('"total":0', '"total":1').replace('"pages":0', '"pages":1').replace('"from":0', '"from":1').replace('"to":0', '"to":1').replace('"items":[]', '"items":[' + rawDoc + ']')
          : rawDoc, { headers: { 'content-type': 'application/json' } })
      })
      const reader = createMorningDocumentReader({ baseUrl, minorUnitDigits: { [currency]: digits }, fetch: fetcher })
      const operation = reader.read(credentials, { ...request(), currency, totalMinor: minor })
      if (accepted) expect((await operation).status).toBe('found')
      else await expectCode(operation, 'MORNING_DOCUMENT_READ_INVALID')
    }
  })
  it('captures original credentials, currency units and request values before an async token response', async () => {
    let release!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    const source = { ...credentials }, input = request(), options = { baseUrl, minorUnitDigits: { USD: 2 }, fetch: vi.fn<typeof fetch>() }
    options.fetch.mockImplementation(async url => {
      if (String(url).endsWith('/account/token')) { await wait; return json({ token: 'token' }) }
      if (String(url).endsWith('/documents/search')) return json(page())
      return json(document())
    })
    const reader = createMorningDocumentReader(options), pending = reader.read(source, input)
    source.apiUser = 'another-user'; source.apiPass = 'another-secret'; input.totalMinor = 1n; input.idempotencyKey = 'changed'; options.minorUnitDigits.USD = 0
    release()
    expect(await pending).toMatchObject({ status: 'found', idempotencyKey: key, totalMinor: 1210n })
    expect(JSON.parse(String(options.fetch.mock.calls[0]![1]?.body))).toEqual({ id: credentials.apiUser, secret: credentials.apiPass })
  })
  it('rejects malformed source/configuration before credentials leave the seam', async () => {
    const f = fixture()
    for (const input of [{ ...request(), totalMinor: -1n }, { ...request(), totalMinor: 9007199254740992n },
      { ...request(), currency: 'JPY' }, { ...request(), idempotencyKey: 'private\nkey' }]) {
      await expectCode(f.reader.read(credentials, input), 'MORNING_DOCUMENT_READ_INPUT')
    }
    expect(f.fetcher).not.toHaveBeenCalled()
    for (const baseUrl of ['http://api.example/v1', 'https://private:password@api.example/v1', 'https://api.example/v1?redirect=other']) {
      expect(() => createMorningDocumentReader({ baseUrl, minorUnitDigits: { USD: 2 } })).toThrow(MorningDocumentReadError)
    }
    expect(() => createMorningDocumentReader({ baseUrl, minorUnitDigits: {} })).toThrow(MorningDocumentReadError)
    expect(() => createMorningDocumentReader({ baseUrl, minorUnitDigits: { USD: 4 } })).toThrow(MorningDocumentReadError)
  })
  it('keeps provider/network/body failures redacted, with missing fresh source remaining unknown', async () => {
    const f = fixture()
    f.fetcher.mockImplementationOnce(async () => json({ token: 'token' })).mockImplementationOnce(async () => json(page())).mockImplementationOnce(async () => json({},404))
    expect(await f.reader.read(credentials, request())).toEqual({ status: 'unknown' })
    for (const bad of [new Response('private broken JSON', { headers: { 'content-type': 'application/json' } }),
      new Response('{}', { headers: { 'content-type': 'text/html' } }),
      new Response('{}', { headers: { 'content-type': 'application/json', 'content-length': '600000' } }),
      new Response(new Uint8Array(524289), { headers: { 'content-type': 'application/json' } }),
      json({ message: 'private provider password' }, 500)]) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(bad)
      const reader = createMorningDocumentReader({ baseUrl, minorUnitDigits: { USD: 2 }, fetch: fetcher })
      await expect(reader.read(credentials, request())).rejects.toSatisfy((error: unknown) => isMorningDocumentReadError(error)
        && !error.message.includes('private') && !JSON.stringify(error).includes('password'))
    }
  })
  describe('for a document that has the key only in its remarks', () => {
    const requestedAt = new Date('2026-07-31T23:30:00Z')
    // In Israel it was August already.
    const lost = { ...document(), description: undefined as string | undefined, documentDate: '2026-08-01' }
    const others = Array.from({ length: 5 }, (_, index) => ({
      ...lost, id: '44444444-4444-4444-8444-00000000000' + index, remarks: 'another-' + index, documentDate: '2026-07-30',
    }))
    /** Filters and pages as Morning's documentation says. */
    function morning(documents: Array<typeof lost>, maxPages = 3) {
      const searches: unknown[] = []
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        const path = String(input).slice(baseUrl.length)
        if (path === '/account/token') return json({ token: 'token' })
        if (path !== '/documents/search') return json(documents.find(each => path === '/documents/' + each.id))
        const { page: number, pageSize, type, ...filter } = JSON.parse(String(init?.body)) as {
          page: number; pageSize: number; type: number[]; description?: string; fromDate?: string; toDate?: string }
        if (number === 1) searches.push(filter)
        const { description, fromDate = '', toDate = '9' } = filter
        const found = documents.filter(each => type.includes(each.type) && each.documentDate >= fromDate && each.documentDate <= toDate
          && (description === undefined || each.description === description))
        const start = (number - 1) * pageSize, items = found.slice(start, start + pageSize)
        return json({ total: found.length, pages: Math.ceil(found.length / pageSize), page: number, pageSize,
          from: items.length ? start + 1 : 0, to: start + items.length, items })
      })
      const reader = createMorningDocumentReader({ baseUrl, minorUnitDigits: { USD: 2 }, pageSize: 2, maxPages, fetch: fetcher })
      return { searches, read: (over: Partial<InvoiceDocumentReadRequest> = { requestedAt }) => reader.read(credentials, { ...request(), ...over }) }
    }
    const byKey = { description: key }, byDays = { fromDate: '2026-07-30', toDate: '2026-08-01' }

    it('looks at the days around the request', async () => {
      const f = morning([...others, lost])
      expect(await f.read()).toMatchObject({ status: 'found', result: { documentId: id, documentNumber: '1001' } })
      expect(f.searches).toEqual([byKey, byDays])
    })
    it('finds a document of an earlier version by its description', async () => {
      const f = morning([...others, { ...lost, description: key, documentDate: '2026-01-01' }])
      expect(await f.read()).toMatchObject({ status: 'found', result: { documentId: id } })
      expect(f.searches).toEqual([byKey])
    })
    it('answers unknown when it cannot look at all documents of those days', async () => {
      expect(await morning([lost, ...others], 2).read()).toEqual({ status: 'unknown' })
    })
    it('answers unknown when the document is of another day, or nobody says when it was requested', async () => {
      expect(await morning([...others, { ...lost, documentDate: '2026-08-02' }]).read()).toEqual({ status: 'unknown' })
      const f = morning([...others, lost])
      expect(await f.read({})).toEqual({ status: 'unknown' })
      expect(f.searches).toEqual([byKey])
    })
    it('refuses to choose between two documents with the key', async () => {
      await expectCode(morning([lost, { ...lost, id: other }]).read(), 'MORNING_DOCUMENT_READ_AMBIGUOUS')
    })
    it('refuses a time that is none', async () => {
      await expectCode(morning([lost]).read({ requestedAt: new Date('yesterday') }), 'MORNING_DOCUMENT_READ_INPUT')
    })
  })
  it('publishes a structural redacted error identity for isolated installs', () => {
    const error = new MorningDocumentReadError('MORNING_DOCUMENT_READ_INVALID')
    expect(isMorningDocumentReadError(error)).toBe(true)
    expect(isMorningDocumentReadError({ name: error.name, code: error.code, message: error.message })).toBe(true)
    expect(isMorningDocumentReadError({ name: error.name, code: error.code, message: 'private raw response' })).toBe(false)
    expect(isMorningDocumentReadError({ name: error.name, code: 'UNKNOWN', message: 'UNKNOWN' })).toBe(false)
    expect(isMorningDocumentReadError(null)).toBe(false)
  })
})
