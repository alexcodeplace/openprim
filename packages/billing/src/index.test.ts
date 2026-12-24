import { PGlite } from '@electric-sql/pglite'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { TransactionalDatabase } from '@openprim/db'
import { withTransactionIdentity } from '@openprim/db'
import { appendEntry, ledgerEntries, ledgerSchema } from '@openprim/ledger'
import { memoryDedupStore } from './dedup-store.test-support.js'
import {
  ChargeIntentPendingError,
  confirmRefund,
  confirmRefundFailed,
  confirmSettlement,
  idempotencyKey,
  ingestWebhook,
  InvalidAmountError,
  isChargeConflictError,
  isLedgerOutdatedError,
  reconcileCharge,
  RefundExceedsPaidError,
  refundCharge,
  settleCharge,
  toMinorUnits,
  WebhookVerificationError,
  type ChargeRequest,
  type ChargeResult,
  type DedupStore,
  type WebhookClaim,
  type IntentStore,
  type LedgerSeam,
  type PaymentProvider,
  type ProviderEvent,
  type RefundResult,
  type ReportPaymentProblem,
} from './index.js'

type TestSchema = typeof ledgerSchema

function asLedgerSeam(): LedgerSeam {
  return { appendEntry: appendEntry as LedgerSeam['appendEntry'] }
}

let shared: Promise<{ client: PGlite; db: TransactionalDatabase<TestSchema> }> | undefined

/** The database of this file, emptied for each test. One for every test takes several gigabytes. */
async function createTestDb(): Promise<TransactionalDatabase<TestSchema>> {
  shared ??= openTestDb()
  const { client, db } = await shared
  await client.exec('TRUNCATE ledger_entries')
  return db
}
afterAll(async () => { await (await shared)?.client.close() })

async function openTestDb() {
  const client = new PGlite()
  const db = withTransactionIdentity(drizzle(client, { schema: ledgerSchema })) as unknown as TransactionalDatabase<TestSchema>
  await client.exec(`
    CREATE TABLE ledger_entries (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      delta bigint NOT NULL,
      currency text,
      reason text NOT NULL,
      ref jsonb,
      idempotency_key text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT NOW()
    );
    CREATE UNIQUE INDEX ledger_entries_idempotency_key_uq ON ledger_entries (idempotency_key);
  `)
  return { client, db }
}

function createFakeDedupStore(
  outcomes: Record<string, WebhookClaim> = {},
): DedupStore & { marked: string[]; claims: string[] } {
  const marked: string[] = []
  const claims: string[] = []
  return {
    marked,
    claims,
    async claim(eventId: string) {
      claims.push(eventId)
      return outcomes[eventId] ?? 'won'
    },
    async markProcessed(eventId: string) {
      marked.push(eventId)
    },
  }
}

type FakeIntent = { status: 'pending' | 'settled'; providerRef?: string; amount: number; currency: string }

function createFakeIntentStore(): IntentStore & {
  intents: Map<string, FakeIntent>
  claims: string[]
  settled: string[]
} {
  const intents = new Map<string, FakeIntent>()
  const claims: string[] = []
  const settled: string[] = []
  return {
    intents,
    claims,
    settled,
    async claimIntent(chargeKey, intent) {
      claims.push(chargeKey)
      const existing = intents.get(chargeKey)
      if (existing) return existing.status === 'settled' ? 'settled' : 'pending'
      intents.set(chargeKey, { status: 'pending', amount: intent.amount, currency: intent.currency })
      return 'won'
    },
    async recordProviderRef(chargeKey, providerRef) {
      const row = intents.get(chargeKey)
      if (row) row.providerRef = providerRef
    },
    async markIntentSettled(chargeKey) {
      settled.push(chargeKey)
      const row = intents.get(chargeKey)
      if (row) row.status = 'settled'
    },
    async listUnsettledIntents(_olderThanMs) {
      return [...intents.entries()]
        .filter(([, v]) => v.status === 'pending')
        .map(([chargeKey, v]) => ({
          chargeKey,
          providerRef: v.providerRef,
          amount: v.amount,
          currency: v.currency,
        }))
    },
  }
}

function createTrackingLedger() {
  const calls: Array<{ key: string; delta: bigint; currency: string | null }> = []
  const insertedKeys = new Set<string>()

  const ledger = {
    async appendEntry(
      _db: unknown,
      input: { key: string; delta: bigint; currency?: string | null; reason: string },
    ) {
      calls.push({ key: input.key, delta: input.delta, currency: input.currency ?? null })
      if (insertedKeys.has(input.key)) return { inserted: false, id: null }
      insertedKeys.add(input.key)
      return { inserted: true, id: `le-${input.key}` }
    },
  }

  return { ledger, calls, insertedKeys }
}

function makeProvider(overrides: Partial<PaymentProvider> & Pick<PaymentProvider, 'provider'>): PaymentProvider {
  return {
    emitsInvoiceOnCharge: false,
    charge: vi.fn(),
    refund: vi.fn(),
    reconcileRefund: vi.fn(async () => ({ kind: 'pending_or_unknown' as const })),
    parseWebhook: vi.fn(),
    ...overrides,
  }
}

describe('idempotencyKey', () => {
  it('is deterministic for the same stable parts', () => {
    const a = idempotencyKey(['charge', 'ord-1'])
    const b = idempotencyKey(['charge', 'ord-1'])
    expect(a).toBe(b)
    expect(a).toBe('charge:ord-1')
  })

  it('is injective when a part contains the separator (no delimiter collision)', () => {
    // Both vectors would collide under a naive join(':') → second appendEntry
    // silently no-ops and overstates the ledger. Encoding keeps them distinct.
    expect(idempotencyKey(['refund', 'ord', '1:r'])).not.toBe(
      idempotencyKey(['refund', 'ord:1', 'r']),
    )
  })
})

describe('toMinorUnits', () => {
  it('coerces integer minor-units to bigint', () => {
    expect(toMinorUnits(1999)).toBe(1999n)
  })

  it('throws on a non-integer amount', () => {
    expect(() => toMinorUnits(19.99)).toThrow(/integer/)
  })
})

describe('settleCharge', () => {
  it('returns clientSecret without posting when requires_client_action', async () => {
    const db = await createTestDb()
    const { ledger, calls } = createTrackingLedger()
    const provider = makeProvider({
      provider: 'stripe',
      charge: vi.fn(async (): Promise<ChargeResult> => ({
        kind: 'requires_client_action',
        chargeKey: 'ord-1',
        providerRef: 'pi_1',
        clientSecret: 'sec_abc',
      })),
    })

    const result = await settleCharge(
      { chargeKey: 'ord-1', amount: 5000, currency: 'usd' },
      { provider, ledger, db, intentStore: createFakeIntentStore() },
    )

    expect(result).toMatchObject({ kind: 'requires_client_action', clientSecret: 'sec_abc' })
    expect(calls).toHaveLength(0)
  })

  it('funnels settled charges once with a namespaced ledger key', async () => {
    const db = await createTestDb()
    const ledger = asLedgerSeam()
    const provider = makeProvider({
      provider: 'stripe',
      charge: vi.fn(async (req: ChargeRequest): Promise<ChargeResult> => ({
        kind: 'settled',
        chargeKey: req.chargeKey,
        providerRef: 'stripe-1',
        amount: req.amount,
        currency: 'USD',
      })),
    })

    const intentStore = createFakeIntentStore()
    await settleCharge({ chargeKey: 'ord-2', amount: 1200, currency: 'ils' }, { provider, ledger, db, intentStore })
    // Second call replays the SAME chargeKey: the intent is already 'settled', so
    // it short-circuits WITHOUT re-calling the provider (no double-charge) and the
    // ledger still holds exactly one entry.
    await settleCharge({ chargeKey: 'ord-2', amount: 1200, currency: 'ils' }, { provider, ledger, db, intentStore })

    expect(provider.charge).toHaveBeenCalledTimes(1)
    const rows = await db.select().from(ledgerEntries)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.idempotencyKey).toBe(idempotencyKey(['charge', 'ord-2']))
    expect(rows[0]?.delta).toBe(1200n)
  })
})

describe('settleCharge durable charge-intent (floor #6 — closes the charge→ledger window)', () => {
  it('claims a durable intent BEFORE calling the provider', async () => {
    const db = await createTestDb()
    const ledger = asLedgerSeam()
    const intentStore = createFakeIntentStore()
    const order: string[] = []
    const provider = makeProvider({
      provider: 'stripe',
      charge: vi.fn(async (req: ChargeRequest): Promise<ChargeResult> => {
        order.push('charge')
        return {
          kind: 'settled',
          chargeKey: req.chargeKey,
          providerRef: 'pi_x',
          amount: req.amount,
          currency: 'USD',
        }
      }),
    })
    // record claim order
    const realClaim = intentStore.claimIntent.bind(intentStore)
    intentStore.claimIntent = async (k, i) => {
      order.push('claim')
      return realClaim(k, i)
    }

    await settleCharge(
      { chargeKey: 'ord-int-1', amount: 5000, currency: 'ils' },
      { provider, ledger, db, intentStore },
    )

    // The claim must precede the provider call — that is what makes a crash
    // between charge and ledger-post leave a recoverable record, not a silent charge.
    expect(order).toEqual(['claim', 'charge'])
    expect(intentStore.settled).toEqual(['ord-int-1'])
    expect(intentStore.intents.get('ord-int-1')?.providerRef).toBe('pi_x')
  })

  it('leaves a RECOVERABLE pending intent (no ledger post) when the ledger crashes after the provider charged', async () => {
    const db = await createTestDb()
    const intentStore = createFakeIntentStore()
    const provider = makeProvider({
      provider: 'stripe',
      charge: vi.fn(async (req: ChargeRequest): Promise<ChargeResult> => ({
        kind: 'settled',
        chargeKey: req.chargeKey,
        providerRef: 'pi_crash',
        amount: req.amount,
        currency: 'USD',
      })),
    })
    const crashingLedger: LedgerSeam = {
      appendEntry: (async () => {
        throw new Error('worker evicted during ledger post')
      }) as LedgerSeam['appendEntry'],
    }

    await expect(
      settleCharge(
        { chargeKey: 'ord-crash', amount: 4200, currency: 'ils' },
        { provider, ledger: crashingLedger, db, intentStore },
      ),
    ).rejects.toThrow(/ledger post/)

    // The window is CLOSED: the charge happened, but a durable pending intent
    // (carrying the provider ref recorded the instant charge returned) survives —
    // a recoverable record, NOT a silent charge-without-record.
    const row = intentStore.intents.get('ord-crash')
    expect(row?.status).toBe('pending')
    expect(row?.providerRef).toBe('pi_crash')
    // No ledger entry posted (the crash was the post itself).
    expect(intentStore.settled).toHaveLength(0)
  })

  it('refuses to re-charge a chargeKey with an in-flight/stuck pending intent', async () => {
    const db = await createTestDb()
    const ledger = asLedgerSeam()
    const intentStore = createFakeIntentStore()
    // Seed a stuck pending intent (a prior crash before settle).
    await intentStore.claimIntent('ord-stuck', { amount: 1000, currency: 'ils' })

    const provider = makeProvider({
      provider: 'stripe',
      charge: vi.fn(async (req: ChargeRequest): Promise<ChargeResult> => ({
        kind: 'settled',
        chargeKey: req.chargeKey,
        providerRef: 'pi_dup',
        amount: req.amount,
        currency: 'USD',
      })),
    })

    await expect(
      settleCharge(
        { chargeKey: 'ord-stuck', amount: 1000, currency: 'ils' },
        { provider, ledger, db, intentStore },
      ),
    ).rejects.toBeInstanceOf(ChargeIntentPendingError)
    // Critically: the provider was NOT called again (no double-charge).
    expect(provider.charge).not.toHaveBeenCalled()
  })

  it('short-circuits a replay of an already-settled chargeKey without calling the provider', async () => {
    const db = await createTestDb()
    const ledger = asLedgerSeam()
    const intentStore = createFakeIntentStore()
    await intentStore.claimIntent('ord-done', { amount: 800, currency: 'ils' })
    await intentStore.markIntentSettled('ord-done')

    const provider = makeProvider({ provider: 'stripe', charge: vi.fn() })
    const result = await settleCharge(
      { chargeKey: 'ord-done', amount: 800, currency: 'ils' },
      { provider, ledger, db, intentStore },
    )

    expect(result).toMatchObject({ kind: 'settled', chargeKey: 'ord-done' })
    expect(provider.charge).not.toHaveBeenCalled()
  })
})

describe('settleCharge for a charge that was paid', () => {
  const again = async (request: Partial<ChargeRequest>, claim: Awaited<ReturnType<IntentStore['claimIntent']>>) => {
    const provider = makeProvider({ provider: 'stripe', charge: vi.fn() })
    const { ledger, calls } = createTrackingLedger()
    const intentStore = { ...createFakeIntentStore(), claimIntent: async () => claim }
    const result = settleCharge({ chargeKey: 'ord-1', amount: 800, currency: 'usd', ...request }, { provider, ledger, db: {} as never, intentStore })
    await result.catch(() => {})
    expect(provider.charge).not.toHaveBeenCalled()
    expect(calls).toEqual([])
    return result
  }
  const paid = { status: 'settled' as const, amount: 800, currency: 'USD', providerRef: 'pi_1' }

  it('returns what was paid', async () => {
    await expect(again({}, paid)).resolves.toEqual({ kind: 'settled', chargeKey: 'ord-1', providerRef: 'pi_1', amount: 800, currency: 'USD' })
    await expect(again({}, { ...paid, providerRef: null })).resolves.toMatchObject({ providerRef: '' })
  })

  it.each([['text', '800'], ['a bigint', 800n]])('takes the amount as %s', async (_name, amount) => {
    await expect(again({}, { ...paid, amount })).resolves.toMatchObject({ kind: 'settled', amount: 800 })
    await expect(again({ amount: 900 }, { ...paid, amount })).rejects.toMatchObject({ code: 'CHARGE_CONFLICT' })
  })

  it.each([['amount', { amount: 900 }], ['currency', { currency: 'EUR' }]])('refuses another %s and says what was paid', async (_name, request) => {
    const error: unknown = await again(request, paid).catch((reason: unknown) => reason)
    expect(isChargeConflictError(error)).toBe(true)
    expect(error).toMatchObject({ code: 'CHARGE_CONFLICT', context: { chargeKey: 'ord-1', amount: 800, currency: 'USD' } })
  })

  it('does not take the row of an open charge for a payment', async () => {
    await expect(again({}, { ...paid, status: 'pending' } as never)).rejects.toBeInstanceOf(ChargeIntentPendingError)
  })

  it('still works with a store that only says that it was settled', async () => {
    await expect(again({}, 'settled')).resolves.toEqual({ kind: 'settled', chargeKey: 'ord-1', providerRef: '', amount: 800, currency: 'usd' })
  })
})

describe('reconcileCharge (M4 active-sweep recovery — never re-charges)', () => {
  it('settles a stuck pending intent from the host resolver outcome, without re-calling the provider', async () => {
    const db = await createTestDb()
    const ledger = asLedgerSeam()
    const intentStore = createFakeIntentStore()
    // A crashed charge: pending intent with a recorded provider ref.
    await intentStore.claimIntent('ord-recover', { amount: 3300, currency: 'ils' })
    await intentStore.recordProviderRef('ord-recover', 'pi_recovered')

    // The host resolver reads the provider/order: the charge DID settle.
    const resolveChargeOutcome = vi.fn(async (chargeKey: string) =>
      chargeKey === 'ord-recover'
        ? { settled: true, providerRef: 'pi_recovered', amount: 3300, currency: 'USD' }
        : null,
    )

    const stale = await intentStore.listUnsettledIntents(0)
    expect(stale.map((i) => i.chargeKey)).toEqual(['ord-recover'])

    const action = await reconcileCharge('ord-recover', {
      intentStore,
      resolveChargeOutcome,
      ledger,
      db,
    })

    expect(action).toBe('settled')
    // The ledger now records the charge (window healed), idempotently keyed.
    const rows = await db.select().from(ledgerEntries)
    expect(rows).toHaveLength(1)
    expect(rows[0]?.idempotencyKey).toBe(idempotencyKey(['charge', 'ord-recover']))
    expect(rows[0]?.delta).toBe(3300n)
    expect(intentStore.intents.get('ord-recover')?.status).toBe('settled')
    // No further provider charge call exists on this path — reconcile only READS.
  })

  it('leaves the intent pending (unresolved) when the resolver cannot confirm a settled charge', async () => {
    const db = await createTestDb()
    const { ledger, calls } = createTrackingLedger()
    const intentStore = createFakeIntentStore()
    await intentStore.claimIntent('ord-unknown', { amount: 500, currency: 'ils' })

    // Resolver returns null (outcome not yet knowable) or unsettled.
    const action = await reconcileCharge('ord-unknown', {
      intentStore,
      resolveChargeOutcome: vi.fn(async () => null),
      ledger,
      db,
    })

    expect(action).toBe('unresolved')
    expect(calls).toHaveLength(0) // no ledger post on an unresolved outcome
    expect(intentStore.intents.get('ord-unknown')?.status).toBe('pending') // stays for next sweep
  })
})

describe('confirmSettlement replay', () => {
  it('no-ops on a replayed settlement for the same chargeKey', async () => {
    const db = await createTestDb()
    const ledger = asLedgerSeam()
    const settlement = { amount: 900, currency: 'USD', providerRef: 'pi_x' }

    await confirmSettlement('ord-3', settlement, { ledger, db })
    await confirmSettlement('ord-3', settlement, { ledger, db })

    const rows = await db.select().from(ledgerEntries)
    expect(rows).toHaveLength(1)
  })

  it('threads settlement currency into the ledger append call', async () => {
    const db = await createTestDb()
    const { ledger, calls } = createTrackingLedger()

    await confirmSettlement('ord-3-currency', { amount: 900, currency: 'USD', providerRef: 'pi_x' }, { ledger, db })

    expect(calls).toEqual([
      expect.objectContaining({
        key: idempotencyKey(['charge', 'ord-3-currency']),
        delta: 900n,
        currency: 'USD',
      }),
    ])
  })

  it('rejects a negative settlement amount — a settlement never debits the ledger', async () => {
    const db = await createTestDb()
    const ledger = asLedgerSeam()

    await expect(
      confirmSettlement('ord-neg', { amount: -100, currency: 'USD', providerRef: 'pi_neg' }, { ledger, db }),
    ).rejects.toThrow(/non-negative/)
    await expect(
      confirmSettlement('ord-neg', { amount: -100, currency: 'USD', providerRef: 'pi_neg' }, { ledger, db }),
    ).rejects.toThrow(InvalidAmountError)

    const rows = await db.select().from(ledgerEntries)
    expect(rows).toHaveLength(0)
  })
})

describe('ingestWebhook settlement path', () => {
  it('posts once via confirmSettlement and skips duplicate settlement webhooks', async () => {
    const db = await createTestDb()
    const ledger = asLedgerSeam()
    const dedup = createFakeDedupStore()
    const dispatch = vi.fn()
    const event: ProviderEvent = {
      eventId: 'evt_settle_1',
      kind: 'settlement',
      chargeKey: 'ord-4',
      providerRef: 'pi_4',
      amount: 2500,
      currency: 'USD',
    }
    const provider = makeProvider({
      provider: 'stripe',
      parseWebhook: vi.fn(async () => event),
    })

    const req = new Request('https://host/webhook', { method: 'POST', body: '{"id":"evt"}' })
    await ingestWebhook(req, { provider, dedupStore: dedup, dispatch, ledger, db })

    const req2 = new Request('https://host/webhook', { method: 'POST', body: '{"id":"evt"}' })
    await ingestWebhook(req2, { provider, dedupStore: dedup, dispatch, ledger, db })

    const rows = await db.select().from(ledgerEntries)
    expect(rows).toHaveLength(1)
    expect(dispatch).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['amount', { amount: 100 }],
    ['currency', { currency: 'EUR' }],
  ])('books nothing when settlementPreflight finds another %s, and still books the payment that fits', async (_name, other) => {
    const db = await createTestDb()
    const fits = { eventId: 'evt_fits', kind: 'settlement' as const, chargeKey: 'ord-6', providerRef: 'pi_6', amount: 2500, currency: 'USD' }
    const events: ProviderEvent[] = [{ ...fits, ...other, eventId: 'evt_other', providerRef: 'pi_other' }, fits]
    const provider = makeProvider({ provider: 'stripe', parseWebhook: vi.fn(async () => events.shift()!) })
    const dispatch = vi.fn(async () => {})
    const deps = {
      provider, dedupStore: createFakeDedupStore(), dispatch, ledger: asLedgerSeam(), db,
      settlementPreflight: async (event: { amount: number; currency: string }) =>
        event.amount === 2500 && event.currency === 'USD' ? 'accept' as const : 'reject' as const,
    }
    const deliver = () => ingestWebhook(new Request('https://host/webhook', { method: 'POST', body: '{}' }), deps)

    expect((await deliver()).status).toBe(200)
    expect(await db.select().from(ledgerEntries)).toHaveLength(0)
    expect(dispatch).not.toHaveBeenCalled()

    expect((await deliver()).status).toBe(200)
    expect(await db.select().from(ledgerEntries)).toMatchObject([{ delta: 2500n, currency: 'USD' }])
    expect(dispatch).toHaveBeenCalledTimes(1)
  })

  it('converges sync settle and a late webhook to one ledger post', async () => {
    const db = await createTestDb()
    const ledger = asLedgerSeam()
    const provider = makeProvider({
      provider: 'stripe',
      charge: vi.fn(async (): Promise<ChargeResult> => ({
        kind: 'settled',
        chargeKey: 'ord-5',
        providerRef: 's5',
        amount: 3000,
        currency: 'USD',
      })),
      parseWebhook: vi.fn(
        async (): Promise<ProviderEvent> => ({
          eventId: 'evt_late',
          kind: 'settlement',
          chargeKey: 'ord-5',
          providerRef: 'pi_5',
          amount: 3000,
          currency: 'USD',
        }),
      ),
    })

    await settleCharge(
      { chargeKey: 'ord-5', amount: 3000, currency: 'ils' },
      { provider, ledger, db, intentStore: createFakeIntentStore() },
    )

    const dedup = createFakeDedupStore()
    const dispatch = vi.fn()
    const req = new Request('https://host/webhook', { method: 'POST', body: '{}' })
    await ingestWebhook(req, { provider, dedupStore: dedup, dispatch, ledger, db })

    const rows = await db.select().from(ledgerEntries)
    expect(rows).toHaveLength(1)
  })
})

describe('ingestWebhook M5 claim floor', () => {
  it('a delivery during the first one, or after its failure, never reports success before the payment is recorded', async () => {
    const db = await createTestDb()
    const holders = new Map<string, string>()
    const processed = new Set<string>()
    const dedupStore: DedupStore = {
      claim: async (id, token) => {
        if (processed.has(id)) return 'processed'
        if (holders.has(id)) return 'in_flight'
        holders.set(id, token)
        return 'won'
      },
      markProcessed: async (id) => { processed.add(id) },
      releaseClaim: async (id, token) => { if (holders.get(id) === token) holders.delete(id) },
    }
    const provider = makeProvider({
      provider: 'stripe',
      parseWebhook: vi.fn(async (): Promise<ProviderEvent> => ({
        eventId: 'evt_retry', kind: 'settlement', chargeKey: 'ord-retry', providerRef: 'pi_retry', amount: 1000, currency: 'USD',
      })),
    })
    const deliver = (dispatch: () => Promise<void> = async () => {}) => ingestWebhook(
      new Request('https://host/webhook', { method: 'POST', body: '{}' }),
      { provider, dedupStore, dispatch, ledger: asLedgerSeam(), db },
    )

    let during: Response | undefined
    const failed = await deliver(async () => {
      during = await deliver()
      throw new Error('fulfilment unavailable')
    })
    expect([during?.status, during?.headers.get('Retry-After'), failed.status]).toEqual([503, '60', 500])
    // One whose claim expired fails while another delivery holds the event: that claim stays.
    await deliver(async () => {
      for (const id of holders.keys()) holders.set(id, 'a later delivery')
      throw new Error('too slow')
    })
    expect([...holders]).toEqual([['evt_retry', 'a later delivery'], ['stripe:settlement:pi_retry:ord-retry', 'a later delivery']])
    holders.clear()
    expect((await deliver()).status).toBe(200)
    expect([...processed]).toEqual(['stripe:settlement:pi_retry:ord-retry', 'evt_retry'])
    expect((await deliver(async () => { throw new Error('must not run again') })).status).toBe(200)
    expect(await db.select().from(ledgerEntries)).toHaveLength(1)
  })

  it.each(['processed', 'lost'])('returns 200 without dispatch or ledger post when the claim is %s', async (claim) => {
    const db = await createTestDb()
    const { ledger, calls } = createTrackingLedger()
    const dedup = createFakeDedupStore({ evt_lost: claim as WebhookClaim })
    const dispatch = vi.fn()
    const provider = makeProvider({
      provider: 'stripe',
      parseWebhook: vi.fn(
        async (): Promise<ProviderEvent> => ({
          eventId: 'evt_lost',
          kind: 'settlement',
          chargeKey: 'ord-6',
          providerRef: 'pi_6',
          amount: 1000,
          currency: 'USD',
        }),
      ),
    })

    const res = await ingestWebhook(
      new Request('https://host/webhook', { method: 'POST', body: '{}' }),
      { provider, dedupStore: dedup, dispatch, ledger, db },
    )

    expect(res.status).toBe(200)
    expect(dispatch).not.toHaveBeenCalled()
    expect(calls).toHaveLength(0)
  })

  it('dispatches once and marks processed for the winning claim', async () => {
    const db = await createTestDb()
    const ledger = asLedgerSeam()
    const dedup = createFakeDedupStore({ evt_win: 'won' })
    const dispatch = vi.fn()
    const provider = makeProvider({
      provider: 'stripe',
      parseWebhook: vi.fn(
        async (): Promise<ProviderEvent> => ({
          eventId: 'evt_win',
          kind: 'other',
          raw: { type: 'customer.created' },
        }),
      ),
    })

    await ingestWebhook(
      new Request('https://host/webhook', { method: 'POST', body: '{}' }),
      { provider, dedupStore: dedup, dispatch, ledger, db },
    )

    expect(dispatch).toHaveBeenCalledTimes(1)
    expect(dedup.marked).toEqual(['evt_win'])
  })
})

describe('ingestWebhook with several events about the same money', () => {
  const settlement = { kind: 'settlement' as const, chargeKey: 'ord-1', providerRef: 'pi_1', amount: 2500, currency: 'USD' }
  const refund = { kind: 'refund' as const, refundKey: 'refund:ord-1:re_1', chargeKey: 'ord-1', providerChargeId: 'pi_1', providerRef: 're_1', amount: 700, currency: 'USD' }

  /** Delivers events to an app that remembers what it has handled. */
  async function open(settlementPreflight?: (event: { eventId: string }) => Promise<'accept' | 'reject'>) {
    const db = await createTestDb()
    const dedupStore = memoryDedupStore()
    const seen: string[] = []
    const book = () => confirmSettlement(settlement.chargeKey, settlement, { ledger: asLedgerSeam(), db })
    const deliver = async (event: ProviderEvent, during: () => Promise<void> = async () => {}) => (await ingestWebhook(
      new Request('https://host/webhook', { method: 'POST', body: '{}' }),
      {
        provider: makeProvider({ provider: 'stripe', parseWebhook: vi.fn(async () => event) }),
        dedupStore, ledger: asLedgerSeam(), db, ...(settlementPreflight ? { settlementPreflight } : {}),
        dispatch: async ({ eventId }) => { await during(); seen.push(eventId) },
      },
    )).status
    return { deliver, seen, dedupStore, book, booked: async () => (await db.select().from(ledgerEntries)).length }
  }

  it.each([['payment', settlement], ['refund', refund]])('dispatches a %s once', async (_name, money) => {
    const { deliver, seen, dedupStore } = await open()
    expect(await deliver({ eventId: 'evt_1', ...money })).toBe(200)
    expect(await deliver({ eventId: 'evt_2', ...money })).toBe(200)
    expect(seen).toEqual(['evt_1'])
    expect(dedupStore.processed()).toContain('evt_2')
  })

  it('dispatches two refunds of one payment', async () => {
    const { deliver, seen } = await open()
    await deliver({ eventId: 'evt_1', ...refund })
    await deliver({ eventId: 'evt_2', ...refund, refundKey: 'refund:ord-1:re_2', providerRef: 're_2' })
    expect(seen).toEqual(['evt_1', 'evt_2'])
  })

  it('dispatches once when two events about a payment come at the same time', async () => {
    const { deliver, seen, booked } = await open()
    const deliverBoth = () => Promise.all(['evt_1', 'evt_2'].map((eventId) => deliver({ eventId, ...settlement })))
    expect((await deliverBoth()).sort()).toEqual([200, 503])
    expect(await deliverBoth()).toEqual([200, 200])
    expect([seen.length, await booked()]).toEqual([1, 1])
  })

  it('dispatches every payment of a provider whose providerRef is the subscription', async () => {
    const { deliver, seen, booked } = await open()
    const paidFor = (month: string) => ({ ...settlement, chargeKey: `I-1:${month}`, providerRef: 'I-1' })
    for (const [index, month] of ['2026-07', '2026-08', '2026-08'].entries()) {
      expect(await deliver({ eventId: `evt_${index}`, ...paidFor(month) })).toBe(200)
    }
    expect([seen, await booked()]).toEqual([['evt_0', 'evt_1'], 2])
  })

  it('dispatches every failed try of a payment, and the payment when it succeeds', async () => {
    const { deliver, seen, booked } = await open()
    const failed = { kind: 'payment_failed' as const, chargeKey: 'ord-1', providerRef: 'pi_1', onItsWay: false, reason: 'card_declined', raw: {} }
    for (const eventId of ['evt_1', 'evt_2', 'evt_2']) expect(await deliver({ eventId, ...failed })).toBe(200)
    expect([seen, await booked()]).toEqual([['evt_1', 'evt_2'], 0])
    expect(await deliver({ eventId: 'evt_3', ...settlement })).toBe(200)
    expect([seen, await booked()]).toEqual([['evt_1', 'evt_2', 'evt_3'], 1])
  })

  it('remembers only the event when the provider has no ID for the payment', async () => {
    const { deliver, seen, dedupStore } = await open()
    for (const eventId of ['evt_1', 'evt_2']) await deliver({ eventId, ...settlement, providerRef: '' })
    expect(seen).toEqual(['evt_1', 'evt_2'])
    expect(dedupStore.processed()).toEqual(['evt_1', 'evt_2'])
  })

  it('goes on with a store that has only the events an earlier version handled', async () => {
    const { deliver, seen, dedupStore, book, booked } = await open()
    await book()
    await dedupStore.markProcessed('evt_1')
    expect(await deliver({ eventId: 'evt_1', ...settlement })).toBe(200)
    expect(seen).toEqual([])
    // The payment has no ID of its own there, so its next event is dispatched. The ledger has it once.
    expect(await deliver({ eventId: 'evt_2', ...settlement })).toBe(200)
    expect(await deliver({ eventId: 'evt_3', ...settlement })).toBe(200)
    expect([seen, await booked()]).toEqual([['evt_2'], 1])
  })

  it('leaves it to the second event when the first one fails', async () => {
    const { deliver, seen } = await open()
    let second: number | undefined
    expect(await deliver({ eventId: 'evt_1', ...settlement }, async () => {
      second = await deliver({ eventId: 'evt_2', ...settlement })
      throw new Error('fulfilment unavailable')
    })).toBe(500)
    expect(second).toBe(503)
    expect(await deliver({ eventId: 'evt_2', ...settlement })).toBe(200)
    expect(await deliver({ eventId: 'evt_1', ...settlement })).toBe(200)
    expect(seen).toEqual(['evt_2'])
  })

  it('starts again when the claims of a stopped server run out', async () => {
    const { deliver, seen, dedupStore } = await open()
    for (const id of ['evt_1', 'stripe:settlement:pi_1:ord-1']) await dedupStore.claim(id, 'stopped')
    expect(await deliver({ eventId: 'evt_1', ...settlement })).toBe(503)
    dedupStore.expire()
    expect(await deliver({ eventId: 'evt_1', ...settlement })).toBe(200)
    expect(seen).toEqual(['evt_1'])
  })

  it('dispatches nothing again when the server stopped before it could mark the event', async () => {
    const { deliver, seen, dedupStore } = await open()
    const mark = dedupStore.markProcessed
    dedupStore.markProcessed = async (id) => { if (id === 'evt_1') throw new Error('stopped'); await mark(id) }
    expect(await deliver({ eventId: 'evt_1', ...settlement })).toBe(200)
    dedupStore.markProcessed = mark
    dedupStore.expire()
    for (const eventId of ['evt_2', 'evt_1']) expect(await deliver({ eventId, ...settlement })).toBe(200)
    expect(seen).toEqual(['evt_1'])
  })

  it('asks the store for IDs of at most 64 characters, however long the charge key is, and tells payments apart', async () => {
    const { deliver, seen, dedupStore } = await open()
    const paidFor = (order: string) => ({ ...settlement, chargeKey: `charge:${'\u00e9'.repeat(100)}${order}`, providerRef: 'pi_3Nispe2eZvKYlo2C00000001' })
    for (const [index, order] of ['a', 'a', 'b'].entries()) expect(await deliver({ eventId: `evt_${index}`, ...paidFor(order) })).toBe(200)
    expect(seen).toEqual(['evt_0', 'evt_2'])
    const money = dedupStore.processed().filter((id) => !id.startsWith('evt_'))
    expect(money).toEqual([expect.stringMatching(/^stripe:settlement:[0-9a-f]{32}$/), expect.stringMatching(/^stripe:settlement:[0-9a-f]{32}$/)])
  })

  it('books a payment that settlementPreflight accepts after it had rejected it', async () => {
    const { deliver, seen, booked } = await open(async ({ eventId }) => eventId === 'evt_1' ? 'reject' : 'accept')
    expect(await deliver({ eventId: 'evt_1', ...settlement })).toBe(200)
    expect([seen, await booked()]).toEqual([[], 0])
    expect(await deliver({ eventId: 'evt_2', ...settlement })).toBe(200)
    expect([seen, await booked()]).toEqual([['evt_2'], 1])
  })
})

describe('ingestWebhook M6 release floor', () => {
  it('leaves the claim unmarked when dispatch throws after its effect', async () => {
    const db = await createTestDb()
    const ledger = asLedgerSeam()
    const dedup = createFakeDedupStore()
    const dispatch = vi.fn(async () => {
      throw new Error('dispatch failed after effect')
    })
    const provider = makeProvider({
      provider: 'stripe',
      parseWebhook: vi.fn(
        async (): Promise<ProviderEvent> => ({
          eventId: 'evt_m6',
          kind: 'other',
          raw: {},
        }),
      ),
    })

    const res = await ingestWebhook(
      new Request('https://host/webhook', { method: 'POST', body: '{}' }),
      { provider, dedupStore: dedup, dispatch, ledger, db },
    )

    expect(res.status).toBe(500)
    expect(dedup.marked).toHaveLength(0)
  })
})

describe('ingestWebhook owns-its-Response floor', () => {
  // The MODULE-OWNED post (confirmSettlement/confirmRefund after a won claim) runs
  // before dispatch. A transient failure there MUST be caught → 500, claim left
  // UNMARKED (TTL-heals; the post is idempotent on its key). ingestWebhook NEVER
  // lets a throw escape — it is the web-standard Request→Response primitive.
  function throwingLedger(): LedgerSeam {
    return {
      appendEntry: (async () => {
        throw new Error('ledger/DB hiccup during module-owned post')
      }) as LedgerSeam['appendEntry'],
    }
  }

  it('returns 500 (not a throw) and leaves the claim unmarked when the settlement post throws', async () => {
    const db = await createTestDb()
    const ledger = throwingLedger()
    const dedup = createFakeDedupStore()
    const dispatch = vi.fn()
    const provider = makeProvider({
      provider: 'stripe',
      parseWebhook: vi.fn(
        async (): Promise<ProviderEvent> => ({
          eventId: 'evt_post_settle',
          kind: 'settlement',
          chargeKey: 'ord-post-1',
          providerRef: 'pi_post_1',
          amount: 1500,
          currency: 'USD',
        }),
      ),
    })

    // Direct await: a thrown exception would propagate and fail the test — that IS
    // the "must not throw" assertion.
    const res = await ingestWebhook(
      new Request('https://host/webhook', { method: 'POST', body: '{}' }),
      { provider, dedupStore: dedup, dispatch, ledger, db },
    )

    expect(res.status).toBe(500)
    expect(dedup.marked).toHaveLength(0)
    expect(dispatch).not.toHaveBeenCalled()
  })

  it('dispatches a refund event without posting a provider-directed ledger reversal', async () => {
    const db = await createTestDb()
    const ledger = throwingLedger()
    const dedup = createFakeDedupStore()
    const dispatch = vi.fn()
    const provider = makeProvider({
      provider: 'stripe',
      parseWebhook: vi.fn(
        async (): Promise<ProviderEvent> => ({
          eventId: 'evt_post_refund',
          kind: 'refund',
          refundKey: idempotencyKey(['refund', 'ord-post-2', 're_x']),
          chargeKey: 'ord-post-2',
          providerChargeId: 'pi_post_2',
          providerRef: 're_x',
          amount: 700,
          currency: 'USD',
        }),
      ),
    })

    const res = await ingestWebhook(
      new Request('https://host/webhook', { method: 'POST', body: '{}' }),
      { provider, dedupStore: dedup, dispatch, ledger, db },
    )

    expect(res.status).toBe(200)
    expect(dedup.marked).toEqual([idempotencyKey(['stripe', 'refund', 're_x', 'refund:ord-post-2:re_x']), 'evt_post_refund'])
    expect(dispatch).toHaveBeenCalledTimes(1)
  })

  it('returns 500 (not a throw) and posts nothing when the dedup claim throws', async () => {
    const db = await createTestDb()
    const { ledger, calls } = createTrackingLedger()
    const dispatch = vi.fn()
    const dedup: DedupStore & { marked: string[] } = {
      marked: [],
      async claim() {
        throw new Error('dedup store unreachable')
      },
      async markProcessed(eventId: string) {
        this.marked.push(eventId)
      },
    }
    const provider = makeProvider({
      provider: 'stripe',
      parseWebhook: vi.fn(
        async (): Promise<ProviderEvent> => ({
          eventId: 'evt_claim_throw',
          kind: 'settlement',
          chargeKey: 'ord-post-3',
          providerRef: 'pi_post_3',
          amount: 1000,
          currency: 'USD',
        }),
      ),
    })

    const res = await ingestWebhook(
      new Request('https://host/webhook', { method: 'POST', body: '{}' }),
      { provider, dedupStore: dedup, dispatch, ledger, db },
    )

    expect(res.status).toBe(500)
    expect(calls).toHaveLength(0)
    expect(dispatch).not.toHaveBeenCalled()
    expect(dedup.marked).toHaveLength(0)
  })

  it('returns 200 (not a throw, not 500) when markProcessed throws after post+dispatch succeeded', async () => {
    // markProcessed-200 floor: the FINAL await runs AFTER the module-owned post AND
    // dispatch already succeeded — the event WAS fully processed, so 200 is truthful
    // and a throw here must NOT escape (the last hole in the never-throws invariant).
    const db = await createTestDb()
    const { ledger, calls } = createTrackingLedger()
    const dispatch = vi.fn()
    const dedup: DedupStore & { marked: string[] } = {
      marked: [],
      async claim() {
        return 'won'
      },
      async markProcessed() {
        throw new Error('markProcessed store write failed')
      },
    }
    const provider = makeProvider({
      provider: 'stripe',
      parseWebhook: vi.fn(
        async (): Promise<ProviderEvent> => ({
          eventId: 'evt_mark_throw',
          kind: 'settlement',
          chargeKey: 'ord-mark-1',
          providerRef: 'pi_mark_1',
          amount: 2200,
          currency: 'USD',
        }),
      ),
    })

    // Direct await: a thrown exception would propagate and fail the test — that IS
    // the "must not throw" assertion for the markProcessed path.
    const res = await ingestWebhook(
      new Request('https://host/webhook', { method: 'POST', body: '{}' }),
      { provider, dedupStore: dedup, dispatch, ledger, db },
    )

    expect(res.status).toBe(200)
    // The effects DID complete (truthful 200, not a spurious 500): the post landed
    // and dispatch ran exactly once — this pins the markProcessed-threw path, not
    // merely that some 200 happened.
    expect(calls).toHaveLength(1)
    expect(dispatch).toHaveBeenCalledTimes(1)
    // markProcessed threw before recording → processed_at stays NULL (the residual).
    expect(dedup.marked).toHaveLength(0)
  })
})

describe('namespacing floor', () => {
  it('does not treat a colliding bare chargeKey entry as already settled', async () => {
    const db = await createTestDb()
    const ledger = asLedgerSeam()

    await appendEntry(db, { key: 'ord-7', delta: 1n, reason: 'foreign-writer' })

    await confirmSettlement('ord-7', { amount: 500, currency: 'USD', providerRef: 'pi_7' }, { ledger, db })

    const rows = await db.select().from(ledgerEntries)
    const billingRow = rows.find((r) => r.idempotencyKey === idempotencyKey(['charge', 'ord-7']))
    expect(billingRow).toBeDefined()
    expect(billingRow?.delta).toBe(500n)
    expect(rows).toHaveLength(2)
  })
})

describe('refundCharge and confirmRefund', () => {
  it('posts a reversing entry once with the refundKey', async () => {
    const db = await createTestDb()
    const ledger = asLedgerSeam()
    const refundKey = idempotencyKey(['refund', 'ord-8', 'r1'])

    await confirmSettlement('ord-8', { amount: 2000, currency: 'USD', providerRef: 'pi_8' }, { ledger, db })

    const provider = makeProvider({
      provider: 'stripe',
      refund: vi.fn(async (): Promise<RefundResult> => ({
        kind: 'refunded',
        refundKey,
        chargeKey: 'ord-8',
        providerRef: 'ref_1',
        amount: 500,
        currency: 'USD',
      })),
    })

    await refundCharge(
      { refundKey, chargeKey: 'ord-8', refundId: 'r1', amount: 500 },
      { provider, ledger, db },
    )
    await refundCharge(
      { refundKey, chargeKey: 'ord-8', refundId: 'r1', amount: 500 },
      { provider, ledger, db },
    )

    const rows = await db
      .select()
      .from(ledgerEntries)
      .where(eq(ledgerEntries.idempotencyKey, refundKey))
    expect(rows).toHaveLength(1)
    expect(rows[0]?.delta).toBe(-500n)
  })

  it('threads refund currency into the ledger append call', async () => {
    const db = await createTestDb()
    const { ledger, calls } = createTrackingLedger()
    const refundKey = idempotencyKey(['refund', 'ord-8', 'r-currency'])

    await confirmRefund(refundKey, { chargeKey: 'ord-8', amount: 500, currency: 'USD' }, { ledger, db })

    expect(calls).toEqual([
      expect.objectContaining({
        key: refundKey,
        delta: -500n,
        currency: 'USD',
      }),
    ])
  })

  describe('a refund that may be in the ledger under another key', () => {
    const id = 're_3Nispe2eZvKYlo2C00000001'
    const requestKey = 'refund:1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed'
    const refund = { chargeKey: 'own-key', amount: 500, currency: 'USD', providerRef: id, providerChargeId: 'pi_1', requestKey }
    const entries = async (db: TransactionalDatabase<TestSchema>) => (await db.select({ key: ledgerEntries.idempotencyKey }).from(ledgerEntries)).map(({ key }) => key)

    it.each([`refund:own-key:${id}`, `refund:pi_1:${id}`, requestKey])('is found under %s', async (key) => {
      const db = await createTestDb()
      const ledger = asLedgerSeam()
      await ledger.appendEntry(db, { key, delta: -500n, currency: 'USD', reason: 'refund' })
      await confirmRefund(`refund:charge-1:${id}`, refund, { ledger, db })
      expect(await entries(db)).toEqual([key])
    })

    it.each([
      ['a saved result', `refund:charge-1:${id}`, `refund:pi_1:${id}`, 'pi_1'],
      ['a request', `refund:charge-1:${id}`, requestKey, 'pi_1'],
      ['some fields of an event', `refund:pi_1:${id}`, `refund:charge-1:${id}`, 'charge-1'],
    ])('is found by %s under a key that it does not know', async (_name, saved, refundKey, chargeKey) => {
      const db = await createTestDb()
      const ledger = asLedgerSeam()
      const { amount, currency } = refund
      await ledger.appendEntry(db, { key: saved, delta: -500n, currency: 'USD', reason: 'refund' })
      await confirmRefund(refundKey, { chargeKey, amount, currency, providerRef: id }, { ledger, db })
      expect(await entries(db)).toEqual([saved])
    })

    it.each(['seller', 'charge'])('is not taken for the equal share of another seller, booked with the %s as charge key', async (which) => {
      const db = await createTestDb()
      const ledger = asLedgerSeam()
      const { currency } = refund
      const sellers = ['seller-a', 'seller-b']
      await confirmRefund(`refund:charge-1:${id}`, { ...refund, chargeKey: 'charge-1', requestKey }, { ledger, db })
      for (const seller of sellers) {
        await confirmRefund(`refund:${seller}:${id}`, { chargeKey: which === 'seller' ? seller : 'charge-1', amount: 250, currency, providerRef: id }, { ledger, db })
      }
      expect((await entries(db)).sort()).toEqual(['charge-1', ...sellers].map((key) => `refund:${key}:${id}`).sort())
    })

    it.each(['refund:pi_2:re_3Nispe2eZvKYlo2C00000002', 'refund:seller-a', 'charge:own-key', 'refund:request-1'])('is booked although its metadata at Stripe names %s, which is taken', async (taken) => {
      const db = await createTestDb()
      const ledger = asLedgerSeam()
      await ledger.appendEntry(db, { key: taken, delta: -500n, currency: 'USD', reason: 'refund' })
      await confirmRefund(`refund:charge-1:${id}`, { ...refund, requestKey: taken }, { ledger, db })
      expect((await entries(db)).sort()).toEqual([taken, `refund:charge-1:${id}`].sort())
    })

    it('is booked when another refund at Stripe was booked for the same request', async () => {
      const db = await createTestDb()
      const ledger = asLedgerSeam()
      const first = 're_3Nispe2eZvKYlo2C00000002'
      await confirmRefund(requestKey, { chargeKey: 'own-key', amount: 500, currency: 'USD', providerRef: first, providerChargeId: 'pi_1' }, { ledger, db })
      await confirmRefund(`refund:charge-1:${first}`, { ...refund, providerRef: first }, { ledger, db })
      expect(await entries(db)).toEqual([requestKey])
      await confirmRefund(`refund:charge-1:${id}`, refund, { ledger, db })
      expect((await entries(db)).sort()).toEqual([requestKey, `refund:charge-1:${id}`].sort())
    })

    it('is not mixed up with another one that an app or a provider gives the same name', async () => {
      const db = await createTestDb()
      const ledger = asLedgerSeam()
      const same = { amount: 500, currency: 'USD' }
      const keys = [
        ...['order-1', 'order-2'].map((order) => idempotencyKey(['refund', order, 'customerrequested'])),
        ...['order-3', 'order-4'].map((order) => idempotencyKey(['refund', order, 're_1'])),
        ...['order-5', 'order-6'].map((order) => idempotencyKey(['refund', order, 'x'])),
      ]
      for (const key of keys.slice(0, 4)) await confirmRefund(key, { chargeKey: key, ...same }, { ledger, db })
      for (const key of keys.slice(4)) await confirmRefund(key, { chargeKey: key, ...same, providerRef: 'returned-by-post' }, { ledger, db })
      expect((await entries(db)).sort()).toEqual(keys.sort())
    })
  })

  describe('a refund that fails after it succeeded', () => {
    const refund = { chargeKey: 'ord-1', amount: 700, currency: 'USD', providerRef: 're_1', providerChargeId: 'pi_1' }
    const key = 'refund:ord-1:re_1'
    const open = async () => {
      const db = await createTestDb()
      const bag = { ledger: asLedgerSeam(), db }
      return {
        succeeds: () => confirmRefund(key, refund, bag),
        fails: () => confirmRefundFailed(key, refund, bag),
        entries: async () => (await db.select().from(ledgerEntries)).map(({ delta }) => delta).sort(),
      }
    }

    it.each([
      ['after it was booked', ['succeeds', 'fails']],
      ['before it was booked', ['fails', 'succeeds']],
      ['twice', ['succeeds', 'fails', 'fails', 'succeeds']],
    ] as const)('leaves nothing in the ledger when it is reported %s', async (_name, calls) => {
      const books = await open()
      for (const call of calls) await books[call]()
      expect(await books.entries()).toEqual([-700n, 700n])
    })

    it('is dispatched once, and does not count as the refund', async () => {
      const db = await createTestDb()
      const seen: string[] = []
      const dedupStore = memoryDedupStore()
      const events: ProviderEvent[] = [
        { eventId: 'evt_1', kind: 'refund', refundKey: key, ...refund },
        { eventId: 'evt_2', kind: 'refund_failed', refundKey: key, ...refund, raw: {} },
        { eventId: 'evt_3', kind: 'refund_failed', refundKey: key, ...refund, raw: {} },
      ]
      for (const event of events) {
        const provider = makeProvider({ provider: 'stripe', parseWebhook: vi.fn(async () => event) })
        const response = await ingestWebhook(new Request('https://host/webhook', { method: 'POST', body: '{}' }), {
          provider, dedupStore, ledger: asLedgerSeam(), db, dispatch: async ({ eventId }) => { seen.push(eventId) },
        })
        expect(response.status).toBe(200)
      }
      expect(seen).toEqual(['evt_1', 'evt_2'])
    })
  })

  it('does not double-refund when the provider replays the same idempotency key', async () => {
    const db = await createTestDb()
    const ledger = asLedgerSeam()
    const refundKey = idempotencyKey(['refund', 'ord-9', 'r1'])
    await confirmSettlement('ord-9', { amount: 1000, currency: 'USD', providerRef: 'pi_9' }, { ledger, db })

    let providerCalls = 0
    const provider = makeProvider({
      provider: 'stripe',
      refund: vi.fn(async (): Promise<RefundResult> => {
        providerCalls += 1
        return {
          kind: 'refunded',
          refundKey,
          chargeKey: 'ord-9',
          providerRef: 'ref_9',
          amount: 200,
          currency: 'USD',
        }
      }),
    })

    await refundCharge(
      { refundKey, chargeKey: 'ord-9', refundId: 'r1', amount: 200 },
      { provider, ledger, db },
    )
    await refundCharge(
      { refundKey, chargeKey: 'ord-9', refundId: 'r1', amount: 200 },
      { provider, ledger, db },
    )

    expect(providerCalls).toBe(2)
    const refundRows = await db
      .select()
      .from(ledgerEntries)
      .where(eq(ledgerEntries.idempotencyKey, refundKey))
    expect(refundRows).toHaveLength(1)
  })
})

describe('two payments for one charge key', () => {
  const first = { eventId: 'evt_1', kind: 'settlement' as const, chargeKey: 'ord-1', providerRef: 'pi_1', amount: 2500, currency: 'USD' }
  const second = { ...first, eventId: 'evt_2', providerRef: 'pi_2' }

  async function open(provider = 'stripe', onProblem?: ReportPaymentProblem) {
    const db = await createTestDb()
    const dedupStore = memoryDedupStore()
    const seen: string[] = []
    const deliver = async (event: ProviderEvent) => (await ingestWebhook(new Request('https://host/webhook', { method: 'POST', body: '{}' }), {
      provider: makeProvider({ provider, parseWebhook: vi.fn(async () => event) }),
      dedupStore, ledger: asLedgerSeam(), db, onProblem, dispatch: async ({ eventId }) => { seen.push(eventId) },
    })).status
    const booked = async () => Object.fromEntries((await db.select().from(ledgerEntries)).map(({ idempotencyKey: key, delta }) => [key, delta]))
    return { db, deliver, seen, booked }
  }

  it('books and reports the second one, and its refund takes it off again', async () => {
    const onProblem = vi.fn()
    const [one, two] = ['pi_1', 'pi_2']
    const { db, deliver, seen, booked } = await open('stripe', onProblem)
    expect(await deliver({ ...first, providerRef: one })).toBe(200)
    expect(await deliver({ ...second, providerRef: two })).toBe(200)
    expect(await booked()).toEqual({ 'charge:ord-1': 2500n, [`charge:ord-1:${two}`]: 2500n })
    expect(onProblem.mock.calls).toEqual([[{
      kind: 'second_payment', chargeKey: 'ord-1', providerRef: two, paidBy: one, amount: 2500, currency: 'USD', message: expect.stringContaining(two),
    }]])
    expect(seen).toEqual(['evt_1'])
    await confirmRefund('refund:ord-1:re_1', { chargeKey: 'ord-1', providerChargeId: two, providerRef: 're_1', amount: 2500, currency: 'USD' }, { ledger: asLedgerSeam(), db })
    expect(Object.values(await booked()).reduce((sum, delta) => sum + delta, 0n)).toBe(2500n)
  })

  it.each([
    ['stripe', 'pi_1', 'ch_1'], ['stripe', 'ch_1', 'pi_1'], ['stripe', 'cs_1', 'pi_1'], ['stripe', 'ch_1', 'ch_2'], ['morning', 'doc-a', 'doc-b'], ['paypal', 'ORDER1', 'CAPTURE1'],
  ])('leaves it to a person when it can be the same payment: %s, %s and %s', async (provider, one, two) => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const onProblem = vi.fn()
    const { deliver, seen, booked } = await open(provider, onProblem)
    expect([await deliver({ ...first, providerRef: one }), await deliver({ ...second, providerRef: two })]).toEqual([200, 200])
    expect([await booked(), seen]).toEqual([{ 'charge:ord-1': 2500n }, ['evt_1', 'evt_2']])
    expect(onProblem).not.toHaveBeenCalled()
    expect(said.mock.calls.flat().join()).toContain(`Payment ${two} (2500 USD in the smallest unit) came for ord-1, which ${one} had paid. It is not booked`)
    said.mockRestore()
  })

  it('reports it again when the report failed', async () => {
    const onProblem = vi.fn(async () => {}).mockRejectedValueOnce(new Error('no mail'))
    const { deliver, booked } = await open('stripe', onProblem)
    await deliver(first)
    expect([await deliver(second), await deliver(second), await deliver(second)]).toEqual([500, 200, 200])
    expect(onProblem).toHaveBeenCalledTimes(2)
    expect(Object.keys(await booked())).toHaveLength(2)
  })

  it('writes it to the log without onProblem, and dispatch gets it as before', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { deliver, seen } = await open()
    await deliver(first)
    await deliver(second)
    expect(said.mock.calls.flat().join()).toMatch(/pi_2.*second one for ord-1.*pi_1/)
    said.mockRestore()
    expect(seen).toEqual(['evt_1', 'evt_2'])
  })

  it('leaves one payment alone that is booked again, or under an ID of another kind', async () => {
    const onProblem = vi.fn()
    const { db, booked } = await open()
    const bag = { ledger: asLedgerSeam(), db, onProblem }
    for (const providerRef of ['pi_1', 'pi_1', 'ch_1', 'own-id', undefined]) await confirmSettlement('ord-1', { amount: 2500, currency: 'USD', ...(providerRef ? { providerRef } : {}) }, bag)
    // An earlier version did not save which payment it was.
    await db.insert(ledgerEntries).values({ idempotencyKey: 'charge:ord-2', delta: 2500n, currency: 'USD', reason: 'earlier' })
    await confirmSettlement('ord-2', { amount: 2500, currency: 'USD', providerRef: 'pi_9' }, bag)
    expect(await booked()).toEqual({ 'charge:ord-1': 2500n, 'charge:ord-2': 2500n })
    expect(onProblem).not.toHaveBeenCalled()
  })
})

describe('a ledger from before the other keys', () => {
  /** It books whatever it gets, as an earlier version does. */
  const outdated = (db: Awaited<ReturnType<typeof createTestDb>>): { ledger: LedgerSeam; db: typeof db } => ({
    ledger: { appendEntry: (tx, { sameAs: _unknown, ...entry }) => appendEntry(tx, entry) }, db,
  })
  const books = async (db: Awaited<ReturnType<typeof createTestDb>>) => (await db.select().from(ledgerEntries)).map(({ idempotencyKey: key }) => key)
  const refund = { chargeKey: 'ord-1', amount: 700, currency: 'USD', providerRef: 're_3PqLmN2eZvKYlo2C', providerChargeId: 'pi_1' }
  const payment = { chargeKey: 'SALE1', providerRef: 'SALE1', amount: 1200, currency: 'USD', subscriptionId: 'I-1', period: '2026-07', paidAt: '2026-07-04T10:00:00.000Z' }

  it('is refused for money that may be booked already, and nothing is booked twice', async () => {
    const db = await createTestDb()
    await db.insert(ledgerEntries).values([
      { idempotencyKey: idempotencyKey(['refund', 'pi_1', refund.providerRef]), delta: -700n, currency: 'USD', reason: 'earlier' },
      { idempotencyKey: idempotencyKey(['charge', 'I-1:2026-07']), delta: 1200n, currency: 'USD', reason: 'earlier' },
    ])
    const before = await books(db)
    const refundKey = idempotencyKey(['refund', 'ord-1', refund.providerRef])
    for (const book of [() => confirmRefund(refundKey, refund, outdated(db)), () => confirmSettlement('SALE1', payment, outdated(db))]) {
      const error: unknown = await book().catch((reason: unknown) => reason)
      expect(isLedgerOutdatedError(error)).toBe(true)
      expect(String(error)).toContain('@openprim/ledger 0.1.9')
    }
    expect(await books(db)).toEqual(before)
  })

  it('still books money that has only one key', async () => {
    const db = await createTestDb()
    await confirmSettlement('ord-1', { amount: 500, currency: 'USD', providerRef: 'pi_1' }, outdated(db))
    expect(await books(db)).toEqual(['charge:ord-1'])
  })

  it('makes a webhook say what to install, and the event counts once after the update', async () => {
    const db = await createTestDb()
    const dedupStore = memoryDedupStore()
    const dispatch = vi.fn()
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const deliver = ({ ledger }: { ledger: LedgerSeam }) => ingestWebhook(new Request('https://host/webhook', { method: 'POST', body: '{}' }), {
      provider: makeProvider({ provider: 'paypal', parseWebhook: vi.fn(async (): Promise<ProviderEvent> => ({ eventId: 'WH-1', kind: 'settlement', ...payment })) }),
      dedupStore, dispatch, ledger, db,
    })
    const refused = await deliver(outdated(db))
    expect([refused.status, await refused.text()]).toEqual([500, expect.stringContaining('npm install @openprim/ledger@latest')])
    expect(said).toHaveBeenCalledTimes(1)
    said.mockRestore()
    expect([dispatch.mock.calls.length, await books(db)]).toEqual([0, []])
    expect((await deliver({ ledger: asLedgerSeam() })).status).toBe(200)
    expect([dispatch.mock.calls.length, await books(db)]).toEqual([1, ['charge:SALE1']])
  })
})

describe('RefundExceedsPaidError (M8)', () => {
  // Billing rejects ONLY the violation it can see WITHOUT reading ledger state —
  // a non-positive / non-integer amount. Settled-charge existence + the amount cap
  // are HOST preconditions (spec floor #8); billing never queries ledger to validate.
  it('rejects non-positive refund amounts', async () => {
    const db = await createTestDb()
    const ledger = asLedgerSeam()
    const refundKey = idempotencyKey(['refund', 'ord-10', 'r1'])

    await expect(
      confirmRefund(refundKey, { chargeKey: 'ord-10', amount: 0, currency: 'USD' }, { ledger, db }),
    ).rejects.toMatchObject({
      code: 'REFUND_EXCEEDS_PAID',
      httpStatus: 422,
    })
  })

  it('rejects a non-integer refund amount', async () => {
    const db = await createTestDb()
    const ledger = asLedgerSeam()
    const refundKey = idempotencyKey(['refund', 'ord-11', 'r1'])

    await expect(
      confirmRefund(refundKey, { chargeKey: 'ord-11', amount: 1.5, currency: 'USD' }, { ledger, db }),
    ).rejects.toBeInstanceOf(RefundExceedsPaidError)
  })
})

describe('ingestWebhook parseWebhook error-class', () => {
  it('returns 400 only for WebhookVerificationError', async () => {
    const db = await createTestDb()
    const ledger = asLedgerSeam()
    const dedup = createFakeDedupStore()
    const provider = makeProvider({
      provider: 'stripe',
      parseWebhook: vi.fn(async () => {
        throw new WebhookVerificationError('bad signature')
      }),
    })

    const res = await ingestWebhook(
      new Request('https://host/webhook', { method: 'POST', body: '{}' }),
      { provider, dedupStore: dedup, dispatch: vi.fn(), ledger, db },
    )

    expect(res.status).toBe(400)
    expect(dedup.claims).toHaveLength(0)
  })

  it('returns 500 for any other parseWebhook throw', async () => {
    const db = await createTestDb()
    const ledger = asLedgerSeam()
    const dedup = createFakeDedupStore()
    const provider = makeProvider({
      provider: 'stripe',
      parseWebhook: vi.fn(async () => {
        throw new Error('paymentIntents.retrieve failed')
      }),
    })

    const res = await ingestWebhook(
      new Request('https://host/webhook', { method: 'POST', body: '{}' }),
      { provider, dedupStore: dedup, dispatch: vi.fn(), ledger, db },
    )

    expect(res.status).toBe(500)
    expect(dedup.claims).toHaveLength(0)
  })
})

describe('the body of a webhook', () => {
  const MEBIBYTE = 1024 * 1024
  const send = async (body: BodyInit | null, headers: Record<string, string> = {}) => {
    const parseWebhook = vi.fn(async (_raw: string): Promise<ProviderEvent> => ({ eventId: 'evt_1', kind: 'other', raw: {} }))
    const request = new Request('https://host/webhook', { method: 'POST', body, headers, duplex: 'half' } as RequestInit)
    const { status } = await ingestWebhook(request, {
      provider: makeProvider({ provider: 'stripe', parseWebhook }), dedupStore: createFakeDedupStore(), dispatch: vi.fn(), ledger: asLedgerSeam(), db: {} as never,
    })
    return { status, read: parseWebhook.mock.calls[0]?.[0] }
  }
  /** Sends pieces without saying how long they are together. */
  const stream = (pieces: number, taken: { count: number }) => new ReadableStream<Uint8Array>({
    pull(controller) {
      if (taken.count === pieces) return controller.close()
      taken.count += 1
      controller.enqueue(new Uint8Array(64 * 1024).fill(97))
    },
  })

  it('reaches the provider as it was sent', async () => {
    expect(await send('{"name":"Zoë €"}')).toEqual({ status: 200, read: '{"name":"Zoë €"}' })
    expect(await send(null)).toEqual({ status: 200, read: '' })
  })

  it('can have a mebibyte', async () => {
    expect((await send('a'.repeat(MEBIBYTE))).status).toBe(200)
    expect((await send(stream(16, { count: 0 }))).status).toBe(200)
  })

  it('is refused when it is larger, and the rest is not read', async () => {
    expect(await send('a'.repeat(MEBIBYTE + 1))).toEqual({ status: 413, read: undefined })
    expect(await send('{}', { 'content-length': String(MEBIBYTE + 1) })).toEqual({ status: 413, read: undefined })
    const taken = { count: 0 }
    expect(await send(stream(1000, taken))).toEqual({ status: 413, read: undefined })
    expect(taken.count).toBeLessThan(30)
  })
})

describe('ingestWebhook raw-bytes guard', () => {
  it('returns retryable 500 (never a drop-it 400) when the body was already consumed', async () => {
    // A pre-consumed body is a HOST misconfiguration, not a forgery. 400 tells the
    // provider to stop retrying → every event in the misconfig window is PERMANENTLY
    // dropped (silent under-post). 500 keeps the provider retrying so the backlog
    // delivers once the host is fixed — the spec error-class rule: 400 is reserved
    // for the typed verification failure, everything else is retryable.
    const db = await createTestDb()
    const ledger = asLedgerSeam()
    const dedup = createFakeDedupStore()
    const provider = makeProvider({ provider: 'stripe' })
    const req = new Request('https://host/webhook', { method: 'POST', body: '{}' })
    await req.text()

    const res = await ingestWebhook(req, {
      provider,
      dedupStore: dedup,
      dispatch: vi.fn(),
      ledger,
      db,
    })

    expect(res.status).toBe(500)
  })
})
