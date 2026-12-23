import { describe, expect, it, vi } from 'vitest'
import {
  deriveDedupKey,
  notify,
  render,
  renderHtml,
  type ChannelAdapter,
  type ChannelResult,
  type DedupStore,
  type NotifyEvent,
  type PreferenceStore,
} from './index.js'

function createMemoryDedupStore(): DedupStore & { keys: Set<string> } {
  const keys = new Set<string>()
  return {
    keys,
    async seen(key) {
      return keys.has(key)
    },
    async mark(key) {
      keys.add(key)
    },
  }
}

function baseEvent(overrides: Partial<NotifyEvent> = {}): NotifyEvent {
  return {
    type: 'order.shipped',
    userId: 'user-1',
    dedupKey: 'evt-1',
    template: { subject: 'Hi {{name}}', body: 'Order {{id}} shipped' },
    data: { name: 'Dana', id: '42' },
    recipients: { email: 'a@example.com', sms: '+15551234' },
    ...overrides,
  }
}

function allEnabledPrefs(channels: string[]): PreferenceStore {
  return {
    getEnabledChannels: vi.fn(async () => channels),
  }
}

describe('render', () => {
  it('substitutes {{key}} and leaves missing keys empty', () => {
    expect(render('Hi {{name}}, order {{id}} / {{missing}}', { name: 'Dana', id: '9' })).toBe(
      'Hi Dana, order 9 / ',
    )
  })
})

describe('renderHtml', () => {
  it('escapes interpolated values', () => {
    expect(renderHtml('<p>{{n}}</p>', { n: '<b>x</b>' })).toBe('<p>&lt;b&gt;x&lt;/b&gt;</p>')
  })
})

describe('deriveDedupKey', () => {
  it('combines event, recipient, and channel', () => {
    const event = baseEvent()
    expect(deriveDedupKey(event, 'email', 'a@example.com')).toBe(
      'evt-1:email:a@example.com',
    )
  })

  it('returns null when neither dedupKey nor id is set (no type fallback)', () => {
    const event = baseEvent({ dedupKey: undefined, id: undefined })
    expect(deriveDedupKey(event, 'email', 'a@example.com')).toBeNull()
  })
})

describe('notify with a store that can claim', () => {
  function claimingStore() {
    const sent = new Set<string>()
    const claims = new Map<string, number>()
    const store = {
      sent, claims,
      seen: vi.fn(async (key: string) => sent.has(key)),
      mark: vi.fn(async (key: string) => { sent.add(key) }),
      claim: vi.fn(async (key: string, seconds: number) => {
        if (sent.has(key) || (claims.get(key) ?? 0) > Date.now()) return false
        claims.set(key, Date.now() + seconds * 1000)
        return true
      }),
      release: vi.fn(async (key: string) => { claims.delete(key) }),
    }
    return store satisfies DedupStore
  }
  const context = (dedup: DedupStore, send: ChannelAdapter['send']) =>
    ({ adapters: [{ channel: 'email', send }], preferences: allEnabledPrefs(['email']), dedup })
  const inProgress = { channel: 'email', status: 'failed', error: { message: 'another call is sending this event', code: 'in_progress', retryable: true } }

  it('sends two equal events at the same moment once, and the second is done after another try', async () => {
    const dedup = claimingStore()
    const send = vi.fn(async (): Promise<ChannelResult> => ({ ok: true, id: 'e1' }))
    const results = await Promise.all([notify(baseEvent(), context(dedup, send)), notify(baseEvent(), context(dedup, send))])
    expect(send).toHaveBeenCalledOnce()
    expect(results.flat()).toContainEqual({ channel: 'email', status: 'sent', id: 'e1' })
    expect(await notify(baseEvent(), context(dedup, send))).toEqual([{ channel: 'email', status: 'deduped' }])
    expect(send).toHaveBeenCalledOnce()
  })

  it('says that another call is sending, and gives the event back when that fails', async () => {
    const dedup = claimingStore()
    let finish!: (result: ChannelResult) => void
    const first = notify(baseEvent(), context(dedup, () => new Promise((resolve) => { finish = resolve })))
    await vi.waitFor(() => expect(finish).toBeDefined())
    const send = vi.fn(async (): Promise<ChannelResult> => ({ ok: true }))
    expect(await notify(baseEvent(), context(dedup, send))).toEqual([inProgress])
    finish({ ok: false, error: { message: 'mailbox full' } })
    expect((await first)[0]).toMatchObject({ status: 'failed', error: { message: 'mailbox full' } })
    expect(await notify(baseEvent(), context(dedup, send))).toEqual([{ channel: 'email', status: 'sent', id: undefined }])
  })

  it('is deduped when the other call finished between the two questions', async () => {
    const dedup = claimingStore()
    dedup.seen.mockResolvedValueOnce(false)
    dedup.sent.add('evt-1:email:a@example.com')
    const send = vi.fn(async (): Promise<ChannelResult> => ({ ok: true }))
    expect(await notify(baseEvent(), context(dedup, send))).toEqual([{ channel: 'email', status: 'deduped' }])
    expect(send).not.toHaveBeenCalled()
  })

  it('stays failed when the event can not be given back', async () => {
    const dedup = claimingStore()
    dedup.release.mockRejectedValue(new Error('database away'))
    const send = async (): Promise<ChannelResult> => { throw new Error('smtp away') }
    expect((await notify(baseEvent(), context(dedup, send)))[0]).toMatchObject({ status: 'failed', error: { message: 'smtp away' } })
  })

  it('keeps what another call has claimed when a send that took too long fails', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 0 })
    try {
      const dedup = claimingStore()
      const slow = async (): Promise<ChannelResult> => {
        vi.setSystemTime(301_000)
        expect(await dedup.claim('evt-1:email:a@example.com', 300)).toBe(true) // another call, which is sending now
        throw new Error('smtp away')
      }
      expect((await notify(baseEvent(), context(dedup, slow)))[0]).toMatchObject({ status: 'failed' })
      expect(await notify(baseEvent(), context(dedup, slow))).toEqual([inProgress])
    } finally {
      vi.useRealTimers()
    }
  })

  it('claims nothing for an event without a key', async () => {
    const dedup = claimingStore()
    const send = vi.fn(async (): Promise<ChannelResult> => ({ ok: true }))
    await notify(baseEvent({ dedupKey: undefined, id: undefined }), context(dedup, send))
    expect(dedup.claim).not.toHaveBeenCalled()
    expect(dedup.release).not.toHaveBeenCalled()
  })
})

describe('notify', () => {
  it('reports what went out as sent, also when the store can not remember it, and keeps the recipient out of the log', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const send = vi.fn(async (): Promise<ChannelResult> => ({ ok: true, id: 'e1' }))
    const dedup: DedupStore = { seen: async () => false, mark: async () => { throw new Error('insert failed for a@example.com') } }
    const results = await notify(baseEvent(), {
      adapters: [{ channel: 'email', send }], preferences: allEnabledPrefs(['email']), dedup,
      retry: async (attempt) => attempt().catch(attempt),
    })
    expect(results).toEqual([{ channel: 'email', status: 'sent', id: 'e1' }])
    expect(send).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledOnce()
    expect(JSON.stringify(warn.mock.calls)).not.toContain('a@example.com')
    warn.mockRestore()
  })

  it('fans out to two registered channels — both send called', async () => {
    const emailSend = vi.fn(async (): Promise<ChannelResult> => ({ ok: true, id: 'e1' }))
    const smsSend = vi.fn(async (): Promise<ChannelResult> => ({ ok: true, id: 's1' }))
    const adapters: ChannelAdapter[] = [
      { channel: 'email', send: emailSend },
      { channel: 'sms', send: smsSend },
    ]

    const results = await notify(baseEvent(), {
      adapters,
      preferences: allEnabledPrefs(['email', 'sms']),
      dedup: createMemoryDedupStore(),
    })

    expect(emailSend).toHaveBeenCalledOnce()
    expect(smsSend).toHaveBeenCalledOnce()
    expect(results).toEqual([
      { channel: 'email', status: 'sent', id: 'e1' },
      { channel: 'sms', status: 'sent', id: 's1' },
    ])
  })

  it('preference opt-out — disabled channel send not called', async () => {
    const emailSend = vi.fn(async (): Promise<ChannelResult> => ({ ok: true }))
    const smsSend = vi.fn(async (): Promise<ChannelResult> => ({ ok: true }))

    const results = await notify(baseEvent(), {
      adapters: [
        { channel: 'email', send: emailSend },
        { channel: 'sms', send: smsSend },
      ],
      preferences: allEnabledPrefs(['email']),
      dedup: createMemoryDedupStore(),
    })

    expect(emailSend).toHaveBeenCalledOnce()
    expect(smsSend).not.toHaveBeenCalled()
    expect(results.find((r) => r.channel === 'sms')?.status).toBe('skipped')
  })

  it('duplicate event key — second notify deduped (single delivery)', async () => {
    const emailSend = vi.fn(async (): Promise<ChannelResult> => ({ ok: true, id: 'e1' }))
    const dedup = createMemoryDedupStore()

    await notify(baseEvent(), {
      adapters: [{ channel: 'email', send: emailSend }],
      preferences: allEnabledPrefs(['email']),
      dedup,
    })
    const second = await notify(baseEvent(), {
      adapters: [{ channel: 'email', send: emailSend }],
      preferences: allEnabledPrefs(['email']),
      dedup,
    })

    expect(emailSend).toHaveBeenCalledOnce()
    expect(second).toEqual([{ channel: 'email', status: 'deduped' }])
  })

  it('channel throw — other still delivers, failure captured (fail-safe)', async () => {
    const emailSend = vi.fn(async (): Promise<ChannelResult> => ({ ok: true, id: 'e1' }))
    const smsSend = vi.fn(async (): Promise<ChannelResult> => {
      throw new Error('sms down')
    })

    const results = await notify(baseEvent(), {
      adapters: [
        { channel: 'email', send: emailSend },
        { channel: 'sms', send: smsSend },
      ],
      preferences: allEnabledPrefs(['email', 'sms']),
      dedup: createMemoryDedupStore(),
    })

    expect(emailSend).toHaveBeenCalledOnce()
    expect(smsSend).toHaveBeenCalledOnce()
    expect(results).toContainEqual({ channel: 'email', status: 'sent', id: 'e1' })
    expect(results).toContainEqual({
      channel: 'sms',
      status: 'failed',
      error: { message: 'sms down', retryable: true },
    })
  })

  it('exactly-once under retry — success then retry does not call send twice', async () => {
    const emailSend = vi.fn(async (): Promise<ChannelResult> => ({ ok: true, id: 'e1' }))
    const retry = async (attempt: () => Promise<ChannelResult>) => {
      const first = await attempt()
      await attempt()
      return first
    }

    await notify(baseEvent(), {
      adapters: [{ channel: 'email', send: emailSend }],
      preferences: allEnabledPrefs(['email']),
      dedup: createMemoryDedupStore(),
      retry,
    })

    expect(emailSend).toHaveBeenCalledOnce()
  })

  it('within-call idempotence is local — unkeyed event, retry after success sends once', async () => {
    const emailSend = vi.fn(async (): Promise<ChannelResult> => ({ ok: true, id: 'e1' }))
    const retry = async (attempt: () => Promise<ChannelResult>) => {
      const first = await attempt()
      await attempt()
      return first
    }

    const results = await notify(baseEvent({ dedupKey: undefined, id: undefined }), {
      adapters: [{ channel: 'email', send: emailSend }],
      preferences: allEnabledPrefs(['email']),
      dedup: createMemoryDedupStore(),
      retry,
    })

    expect(emailSend).toHaveBeenCalledOnce()
    expect(results).toEqual([{ channel: 'email', status: 'sent', id: 'e1' }])
  })

  it('granularity — two distinct-id events (no dedupKey) to same recipient/channel BOTH deliver', async () => {
    const emailSend = vi.fn(async (): Promise<ChannelResult> => ({ ok: true, id: 'e1' }))
    const dedup = createMemoryDedupStore()
    const adapters: ChannelAdapter[] = [{ channel: 'email', send: emailSend }]
    const prefs = allEnabledPrefs(['email'])

    const first = await notify(
      baseEvent({ dedupKey: undefined, id: 'a' }),
      { adapters, preferences: prefs, dedup },
    )
    const second = await notify(
      baseEvent({ dedupKey: undefined, id: 'b' }),
      { adapters, preferences: prefs, dedup },
    )

    expect(emailSend).toHaveBeenCalledTimes(2)
    expect(first).toEqual([{ channel: 'email', status: 'sent', id: 'e1' }])
    expect(second).toEqual([{ channel: 'email', status: 'sent', id: 'e1' }])
  })

  it('timing — failed first attempt then retry RE-SENDS (record on success only)', async () => {
    let calls = 0
    const emailSend = vi.fn(async (): Promise<ChannelResult> => {
      calls += 1
      return calls === 1
        ? { ok: false, error: { message: 'transient', retryable: true } }
        : { ok: true, id: 'e1' }
    })
    const retry = async (attempt: () => Promise<ChannelResult>) => {
      let result = await attempt()
      for (let i = 0; i < 1 && !result.ok; i += 1) {
        result = await attempt()
      }
      return result
    }

    const results = await notify(baseEvent(), {
      adapters: [{ channel: 'email', send: emailSend }],
      preferences: allEnabledPrefs(['email']),
      dedup: createMemoryDedupStore(),
      retry,
    })

    expect(emailSend).toHaveBeenCalledTimes(2)
    expect(results).toEqual([{ channel: 'email', status: 'sent', id: 'e1' }])
  })
})
