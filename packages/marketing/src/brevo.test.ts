import { describe, expect, it, vi } from 'vitest'
import {
  createMemoryComplianceStore,
  type CampaignLegalContext,
} from './compliance.js'
import { MarketingProviderError } from './index.js'
import { createAutomation } from './automation.js'
import { createBrevoDoubleOptInContact, brevo } from './brevo.js'
import { campaignListName } from './brevo-lists.js'

const legal: CampaignLegalContext = {
  region: 'EU',
  oneClickUnsubscribeUrl: 'https://example.com/unsub',
  legal: {
    spf: true,
    dkim: true,
    dmarc: true,
    physicalPostalAddress: '1 Market St',
    advertisingLabel: 'Ad',
  },
}

function createFetchMock(handlers: Record<string, (init?: RequestInit) => Response | Promise<Response>>) {
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const handler = Object.entries(handlers).find(([pattern]) => url.includes(pattern))?.[1]
    if (!handler) {
      return new Response(JSON.stringify({ message: `unmocked ${url}` }), { status: 500 })
    }
    return handler(init)
  }) as typeof fetch
}

describe('brevo', () => {
  it('maps createBrevoDoubleOptInContact to Brevo native double opt-in', async () => {
    const fetchImpl = createFetchMock({
      '/contacts/doubleOptinConfirmation': () => new Response(null, { status: 204 }),
    })

    await createBrevoDoubleOptInContact(
      { apiKey: 'key', fetch: fetchImpl },
      {
        email: 'a@example.com',
        attributes: { LOCALE: 'en', SOURCE_PAGE: '/en' },
      },
      {
        listId: 12,
        templateId: 34,
        redirectionUrl: 'https://example.com/en/waitlist/confirmed',
      },
    )

    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.brevo.com/v3/contacts/doubleOptinConfirmation',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          email: 'a@example.com',
          attributes: { LOCALE: 'en', SOURCE_PAGE: '/en' },
          includeListIds: [12],
          templateId: 34,
          redirectionUrl: 'https://example.com/en/waitlist/confirmed',
        }),
      }),
    )
  })

  it('does not follow a redirect, so the key stays with Brevo', async () => {
    const adapter = (fetchImpl: typeof fetch) => brevo({
      apiKey: 'key', fetch: fetchImpl, senderEmail: 'news@example.com', complianceStore: createMemoryComplianceStore(),
    })
    for (const status of [301, 302, 303, 307, 308]) {
      const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status, headers: { location: 'https://elsewhere.invalid/' } }))
      await expect(adapter(fetchImpl).lists()).rejects.toMatchObject({ name: 'MarketingProviderError', retryable: false })
      expect(fetchImpl).toHaveBeenCalledTimes(1)
      expect(fetchImpl.mock.calls[0]![1]?.redirect).toBe('manual')
    }
  })

  it('classifies native double-opt-in errors', async () => {
    const fetchImpl = createFetchMock({
      '/contacts/doubleOptinConfirmation': () =>
        new Response(JSON.stringify({ message: 'invalid template' }), { status: 400 }),
    })

    await expect(
      createBrevoDoubleOptInContact(
        { apiKey: 'key', fetch: fetchImpl },
        { email: 'a@example.com' },
        {
          listId: 12,
          templateId: 34,
          redirectionUrl: 'https://example.com/en/waitlist/confirmed',
        },
      ),
    ).rejects.toBeInstanceOf(MarketingProviderError)
  })

  it('maps upsertContact to the Brevo contacts endpoint', async () => {
    const fetchImpl = createFetchMock({
      '/contacts': () => new Response(JSON.stringify({ id: 1 }), { status: 201 }),
    })

    const adapter = brevo({
      apiKey: 'key',
      fetch: fetchImpl,
      senderEmail: 'news@example.com',
      complianceStore: createMemoryComplianceStore(),
    })

    await adapter.upsertContact({ email: 'a@example.com' }, '12')

    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.brevo.com/v3/contacts',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          email: 'a@example.com',
          updateEnabled: true,
          listIds: [12],
        }),
      }),
    )
  })

  it('disables contact updates when requested', async () => {
    const fetchImpl = createFetchMock({
      '/contacts': () => new Response(JSON.stringify({ id: 1 }), { status: 201 }),
    })

    const adapter = brevo({
      apiKey: 'key',
      fetch: fetchImpl,
      senderEmail: 'news@example.com',
      complianceStore: createMemoryComplianceStore(),
    })

    await adapter.upsertContact({ email: 'a@example.com' }, '12', { updateEnabled: false })

    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.brevo.com/v3/contacts',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          email: 'a@example.com',
          updateEnabled: false,
          listIds: [12],
        }),
      }),
    )
  })

  it('classifies an error response to MarketingProviderError', async () => {
    const fetchImpl = createFetchMock({
      '/contacts/lists': () =>
        new Response(JSON.stringify({ message: 'invalid api key' }), { status: 401 }),
    })

    const adapter = brevo({
      apiKey: 'bad',
      fetch: fetchImpl,
      senderEmail: 'news@example.com',
      complianceStore: createMemoryComplianceStore(),
    })

    await expect(adapter.createList('Weekly')).rejects.toBeInstanceOf(MarketingProviderError)
  })

  it('makes no list with a name that is kept for the lists of campaigns, whatever its mark is', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ id: 12 }), { status: 201 }))
    const adapter = brevo({ apiKey: 'key', fetch: fetchImpl, senderEmail: 'news@example.com', complianceStore: createMemoryComplianceStore() })
    for (const name of [await campaignListName('7', 12, [1]), ' campaign 7,  People with consent from lists 1, 2 (0000000000000000)']) {
      await expect(adapter.createList(name)).rejects.toMatchObject({ name: 'MarketingProviderError', retryable: false })
    }
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(await adapter.createList('People with consent')).toEqual({ id: '12', name: 'People with consent' })
  })

  it('keeps the words of Brevo and of the network in the cause, and out of the message', async () => {
    const words = 'Contact ada@example.com is blocked'
    const create = (fetchImpl: typeof fetch) =>
      brevo({ apiKey: 'key', fetch: fetchImpl, senderEmail: 'news@example.com', complianceStore: createMemoryComplianceStore() })
        .createList('Weekly')
        .then(() => undefined, (reason: unknown) => reason as MarketingProviderError)

    const refused = await create(createFetchMock({
      '/contacts/lists': () => new Response(JSON.stringify({ code: 'invalid_parameter', message: words }), { status: 400 }),
    }))
    expect(refused).toMatchObject({ message: 'brevo request failed (400)', retryable: false, cause: { status: 400, code: 'invalid_parameter', message: words } })

    const busy = await create(createFetchMock({ '/contacts/lists': () => new Response(JSON.stringify({ message: words }), { status: 429 }) }))
    expect(busy).toMatchObject({ message: 'brevo request failed (429)', retryable: true, cause: { status: 429, message: words } })
    const silent = await create(createFetchMock({ '/contacts/lists': () => new Response('no JSON', { status: 503 }) }))
    expect(silent).toMatchObject({ retryable: true, cause: { status: 503 } })

    const broken = new Error(words)
    const failed = await create((async () => { throw broken }) as typeof fetch)
    expect(failed).toMatchObject({ message: 'brevo request failed', retryable: true, cause: broken })
  })

  it('skips the Brevo sendNow call when every recipient fails the compliance gate', async () => {
    const fetchImpl = createFetchMock({
      '/emailCampaigns/99/sendNow': () => new Response(null, { status: 204 }),
      '/contacts/lists/3/contacts': () =>
        new Response(JSON.stringify({ contacts: [{ id: 1, email: 'new@example.com' }], count: 1 }), { status: 200 }),
      '/contacts/lists/3': () => new Response(JSON.stringify({ id: 3, name: 'News', folderId: 1 }), { status: 200 }),
      '/emailCampaigns/99': () =>
        new Response(JSON.stringify({ status: 'draft', recipients: { lists: [3] } }), { status: 200 }),
    })

    const complianceStore = createMemoryComplianceStore()
    const adapter = brevo({
      apiKey: 'key',
      fetch: fetchImpl,
      senderEmail: 'news@example.com',
      complianceStore,
    })

    const result = await adapter.sendCampaign('99', {
      trackingBaseUrl: 'https://track.example',
      legal,
    })

    expect(result.sent).toEqual([])
    expect(result.refused).toHaveLength(1)
    expect(fetchImpl).not.toHaveBeenCalledWith(
      'https://api.brevo.com/v3/emailCampaigns/99/sendNow',
      expect.anything(),
    )
  })

  it('maps campaignStats from the nested statistics.globalStats object', async () => {
    const fetchImpl = createFetchMock({
      '/emailCampaigns/55': () =>
        new Response(
          JSON.stringify({
            statistics: {
              globalStats: {
                uniqueViews: 10,
                uniqueClicks: 4,
                hardBounces: 2,
                unsubscriptions: 1,
              },
            },
          }),
          { status: 200 },
        ),
    })

    const adapter = brevo({
      apiKey: 'key',
      fetch: fetchImpl,
      senderEmail: 'news@example.com',
      complianceStore: createMemoryComplianceStore(),
    })

    const stats = await adapter.campaignStats('55')

    expect(stats).toEqual({ opens: 10, clicks: 4, bounces: 2, unsubs: 1 })
    // Proves the base campaign GET with query filters, NOT a /statistics subpath.
    const calledUrl = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as string
    expect(calledUrl).toContain('/emailCampaigns/55')
    expect(calledUrl).toContain('statistics=globalStats')
    expect(calledUrl).not.toContain('/55/statistics')
  })

  it('maps syncSuppression to real blockedAt + structured reason.code', async () => {
    const fetchImpl = createFetchMock({
      '/smtp/blockedContacts': () =>
        new Response(
          JSON.stringify({
            contacts: [
              {
                email: 'a@x.com',
                blockedAt: '2026-03-01T12:00:00.000Z',
                reason: { code: 'hardBounce', message: '...' },
              },
              {
                email: 'b@x.com',
                blockedAt: '2026-03-02T00:00:00.000Z',
                reason: { code: 'unsubscribedViaEmail' },
              },
              {
                email: 'c@x.com',
                blockedAt: '2026-03-03T00:00:00.000Z',
                reason: { code: 'adminBlocked' },
              },
            ],
            count: 3,
          }),
          { status: 200 },
        ),
    })

    const adapter = brevo({
      apiKey: 'key',
      fetch: fetchImpl,
      senderEmail: 'news@example.com',
      complianceStore: createMemoryComplianceStore(),
    })

    const entries = await adapter.syncSuppression()

    // Real suppressedAt passthrough — the blockedAt values, NOT epoch-0 (1970).
    expect(entries.map((e) => e.suppressedAt)).toEqual([
      '2026-03-01T12:00:00.000Z',
      '2026-03-02T00:00:00.000Z',
      '2026-03-03T00:00:00.000Z',
    ])
    expect(entries.map((e) => e.reason)).toEqual(['bounce', 'unsubscribe', 'manual'])
  })

  describe('reads to the end', () => {
    const pagesOf = (field: string, entries: object[], { most = 50, change = () => undefined }: { most?: number; change?: (offset: number) => void } = {}) => {
      const offsets: number[] = []
      const fetchImpl = (async (url) => {
        const { searchParams } = new URL(String(url))
        const [offset, limit] = [Number(searchParams.get('offset')), Number(searchParams.get('limit'))]
        offsets.push(offset)
        change(offset)
        expect([limit <= most, searchParams.get('sort')]).toEqual([true, 'asc'])
        return new Response(JSON.stringify({ [field]: entries.slice(offset, offset + limit), count: entries.length }), { status: 200 })
      }) as typeof fetch
      return { offsets, adapter: brevo({ apiKey: 'key', fetch: fetchImpl, senderEmail: 'news@example.com', complianceStore: createMemoryComplianceStore() }) }
    }
    const lists = (count: number) => Array.from({ length: count }, (_, n) => ({ id: n + 1, name: `List ${n + 1}` }))
    const blocked = (count: number) => Array.from({ length: count }, (_, n) => ({ email: `p${n + 1}@example.com`, blockedAt: '2026-03-01T12:00:00.000Z', reason: { code: 'hardBounce' } }))

    it('all lists', async () => {
      const { adapter, offsets } = pagesOf('lists', lists(101))
      expect(await adapter.lists()).toEqual(lists(101).map(({ id, name }) => ({ id: String(id), name })))
      expect(offsets).toEqual([0, 50, 100])
    })

    it('all blocked people, and those who come meanwhile', async () => {
      const people = blocked(150)
      const { adapter, offsets } = pagesOf('contacts', people, { most: 100, change: (offset) => { if (offset === 100) people.push({ ...people[0]!, email: 'new@example.com' }) } })
      expect((await adapter.syncSuppression()).map(({ email }) => email)).toEqual([...blocked(150).map(({ email }) => email), 'new@example.com'])
      expect(offsets).toEqual([0, 100])
    })

    it('or throws when somebody goes, because another one was on no page', async () => {
      const people = blocked(150)
      const { adapter } = pagesOf('contacts', people, { most: 100, change: (offset) => { if (offset === 100) people.shift() } })
      await expect(adapter.syncSuppression()).rejects.toMatchObject({ message: 'brevo changed while it was read', retryable: true })
    })

    it('and an account without any gives none', async () => {
      const adapter = brevo({ apiKey: 'key', fetch: createFetchMock({ '/v3/': () => new Response('{}', { status: 200 }) }), senderEmail: 'news@example.com', complianceStore: createMemoryComplianceStore() })
      expect([await adapter.lists(), await adapter.syncSuppression()]).toEqual([[], []])
    })
  })

  it.each(['key-\u2028', 'מפתח', 'a\nb', '', ' ', undefined as unknown as string])('refuses a key that is missing or that no request can carry before it asks, and does not repeat it: %j', async (apiKey) => {
    const fetchImpl = vi.fn<typeof fetch>()
    const adapter = brevo({ apiKey, fetch: fetchImpl, senderEmail: 'news@example.com', complianceStore: createMemoryComplianceStore() })
    for (const call of [
      () => adapter.upsertContact({ email: 'a@example.com' }),
      () => adapter.lists(),
      () => createBrevoDoubleOptInContact({ apiKey, fetch: fetchImpl }, { email: 'a@example.com' }, { listId: 1, templateId: 2, redirectionUrl: 'https://example.com' }),
    ]) {
      const error = await call().catch((thrown: unknown) => thrown)
      expect(error).toBeInstanceOf(MarketingProviderError)
      expect(error).toMatchObject({ message: 'brevo invalid API key', provider: 'brevo', retryable: false })
      expect((error as MarketingProviderError).cause).toBeUndefined()
    }
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('exposes supports flags that gate capability subpaths', () => {
    const adapter = brevo({
      apiKey: 'key',
      senderEmail: 'news@example.com',
      complianceStore: createMemoryComplianceStore(),
    })

    expect(adapter.supports).toEqual({
      segments: true,
      scheduling: true,
      automation: false,
    })
  })

  it('refuses an automation on a list, which starts for people without consent too, and says what to use', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
    const adapter = brevo({ apiKey: 'key', fetch: fetchImpl, senderEmail: 'news@example.com', complianceStore: createMemoryComplianceStore() })
    const refusal = { name: 'UnsupportedOperation', capability: 'automation', message: expect.stringMatching(/everybody who joins.*custom event/) }
    await expect(createAutomation(adapter, { name: 'Welcome', listId: '1' })).rejects.toMatchObject(refusal)
    await expect(adapter.createAutomation()).rejects.toMatchObject(refusal)
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
