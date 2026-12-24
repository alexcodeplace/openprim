import { appendEntry, ledgerEntries } from '@openprim/ledger'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ingestWebhook, settleCharge, type LedgerSeam, type PaymentProvider, type ProviderEvent } from '../index.js'
import { startPg } from '../pg-harness.js'
import { dbIntents, dbWebhookEvents, pushSchema, reconcileOpenCharges } from './index.js'

let pg: Awaited<ReturnType<typeof startPg>>
beforeAll(async () => { pg = await startPg() }, 120_000)
afterAll(async () => { await pg?.stop() }, 30_000)
beforeEach(async () => { await pg.pool.query('TRUNCATE webhook_events, charge_intents, ledger_entries') })

const ledger: LedgerSeam = { appendEntry: appendEntry as LedgerSeam['appendEntry'] }
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const booked = async () => (await pg.db.select({ key: ledgerEntries.idempotencyKey, delta: ledgerEntries.delta }).from(ledgerEntries))

it('creates its tables when ten servers start at the same moment', async () => {
  for (let round = 0; round < 5; round++) {
    await pg.pool.query('DROP TABLE webhook_events, charge_intents')
    await Promise.all(Array.from({ length: 10 }, () => pushSchema(pg.db)))
  }
  expect(await dbWebhookEvents(pg.db).claim('evt_1', 'a')).toBe('won')
  expect(await dbIntents(pg.db).claimIntent('order-1', { amount: 1250n, currency: 'EUR' })).toBe('won')
})

describe('one webhook event that is delivered many times at once', () => {
  const event: ProviderEvent = { eventId: 'evt_1', kind: 'settlement', chargeKey: 'order-1', providerRef: 'pi_1', amount: 1250n, currency: 'EUR' }
  const deliver = (dispatch: () => Promise<void>) => ingestWebhook(new Request('https://shop.example/webhook', { method: 'POST', body: '{}' }), {
    provider: { parseWebhook: async () => event } as unknown as PaymentProvider, dedupStore: dbWebhookEvents(pg.db), ledger, db: pg.db, dispatch,
  })

  it('runs once', async () => {
    let runs = 0
    const answers = await Promise.all(Array.from({ length: 20 }, () => deliver(async () => { runs++; await pause(200) })))
    expect(runs).toBe(1)
    expect(answers.filter(({ status }) => status === 200).length).toBeGreaterThanOrEqual(1)
    expect(answers.every(({ status }) => status === 200 || status === 503)).toBe(true)
    expect(await booked()).toEqual([{ key: 'charge:order-1', delta: 1250n }])
    expect((await deliver(async () => { runs++ })).status).toBe(200)
    expect(runs).toBe(1)
  })

  it('runs again at once after it failed, and then once', async () => {
    expect((await deliver(async () => { throw new Error('the mail server is down') })).status).toBe(500)
    let runs = 0
    await Promise.all(Array.from({ length: 20 }, () => deliver(async () => { runs++; await pause(200) })))
    expect(runs).toBe(1)
    expect(await booked()).toHaveLength(1)
  })

  it('has one winner when an old claim ran out', async () => {
    const store = dbWebhookEvents(pg.db)
    await store.claim('evt_1', 'crashed')
    await pg.pool.query("UPDATE webhook_events SET claimed_at = now() - interval '6 minutes'")
    const claims = await Promise.all(Array.from({ length: 20 }, (_, i) => store.claim('evt_1', `next-${i}`)))
    expect(claims.filter((claim) => claim === 'won')).toHaveLength(1)
    expect(claims.filter((claim) => claim === 'in_flight')).toHaveLength(19)
  })
})

describe('one charge that is made many times at once', () => {
  const charge = { chargeKey: 'order-1', amount: 1250n, currency: 'EUR' }
  const providerThat = (answers: () => Promise<void>) => {
    let charges = 0
    const provider = {
      async charge() {
        charges++
        await answers()
        return { kind: 'settled', ...charge, providerRef: 'pi_1' }
      },
    } as unknown as PaymentProvider
    return { settle: () => settleCharge(charge, { provider, ledger, db: pg.db, intentStore: dbIntents(pg.db) }), charges: () => charges }
  }

  it('asks the provider once', async () => {
    const { settle, charges } = providerThat(() => pause(200))
    const results = await Promise.allSettled(Array.from({ length: 20 }, settle))
    expect(charges()).toBe(1)
    expect(results.filter(({ status }) => status === 'fulfilled').length).toBeGreaterThanOrEqual(1)
    for (const result of results) if (result.status === 'rejected') expect(result.reason).toMatchObject({ code: 'CHARGE_INTENT_PENDING' })
    expect(await booked()).toEqual([{ key: 'charge:order-1', delta: 1250n }])
    expect(await settle()).toMatchObject({ kind: 'settled', amount: 1250n })
    expect(charges()).toBe(1)
  })

  it('stays open after a crash, and many timers book it once', async () => {
    const { settle, charges } = providerThat(async () => { throw new Error('the connection was lost') })
    await expect(settle()).rejects.toThrow('the connection was lost')
    await expect(settle()).rejects.toMatchObject({ code: 'CHARGE_INTENT_PENDING' })
    expect(charges()).toBe(1)

    await pg.pool.query("UPDATE charge_intents SET claimed_at = now() - interval '10 minutes'")
    const intentStore = dbIntents(pg.db)
    const timer = () => reconcileOpenCharges({ db: pg.db, ledger, resolveChargeOutcome: async ({ amount, currency }) => ({ settled: true, providerRef: 'pi_1', amount, currency }) })
    await Promise.all(Array.from({ length: 10 }, timer))
    expect(await booked()).toEqual([{ key: 'charge:order-1', delta: 1250n }])
    expect(await intentStore.listUnsettledIntents(0)).toEqual([])
    expect(await settle()).toMatchObject({ kind: 'settled' })
  })

  it('is taken by one timer, and many timers at once share the work', async () => {
    const intentStore = dbIntents(pg.db)
    const keys = Array.from({ length: 30 }, (_, i) => `order-${i}`)
    for (const chargeKey of keys) await intentStore.claimIntent(chargeKey, { amount: 1250n, currency: 'EUR' })
    await pg.pool.query("UPDATE charge_intents SET claimed_at = now() - interval '10 minutes'")
    const asked: string[] = []
    const timer = () => reconcileOpenCharges({ db: pg.db, ledger, resolveChargeOutcome: async ({ chargeKey }) => { asked.push(chargeKey); await pause(20); return null } })
    const taken = await Promise.all(Array.from({ length: 8 }, timer))
    expect(asked.sort()).toEqual(keys.sort())
    expect(taken.reduce((sum, each) => sum + each, 0)).toBe(30)
  })
})
