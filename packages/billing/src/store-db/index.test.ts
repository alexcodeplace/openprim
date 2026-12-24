import type { Database } from '@openprim/db'
import { createPgliteClient } from '@openprim/db/pglite'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { settleCharge, type LedgerSeam, type PaymentProvider } from '../index.js'
import { billingSchema, chargeIntents, dbIntents, dbWebhookEvents, pushSchema, reconcileOpenCharges, webhookEvents, type ReconcileOpenChargesDeps } from './index.js'

const db = createPgliteClient({ schema: billingSchema })
beforeAll(async () => {
  await pushSchema(db)
  await pushSchema(db) // a second time changes nothing
})
beforeEach(async () => { await db.execute(sql`TRUNCATE webhook_events, charge_intents`) })
afterAll(async () => { await db.$client.close() })
const later = (column: 'webhook_events' | 'charge_intents', ms: number) =>
  db.execute(sql`UPDATE ${sql.identifier(column)} SET claimed_at = claimed_at - ${ms} * interval '1 millisecond'`)

describe('dbWebhookEvents', () => {
  const store = dbWebhookEvents(db)

  it('gives an event to one delivery, and tells the others whether it is done', async () => {
    expect(await store.claim('evt_1', 'a')).toBe('won')
    expect(await store.claim('evt_1', 'b')).toBe('in_flight')
    expect(await store.claim('evt_2', 'c')).toBe('won')
    await store.markProcessed('evt_1')
    expect(await store.claim('evt_1', 'd')).toBe('processed')
    await later('webhook_events', 24 * 60 * 60_000)
    expect(await store.claim('evt_1', 'e')).toBe('processed')
    expect(await store.claim('evt_2', 'f')).toBe('won')
  })

  it('gives it to the next delivery after a release, or after five minutes', async () => {
    await store.claim('evt_1', 'a')
    await store.releaseClaim('evt_1', 'a')
    expect(await store.claim('evt_1', 'b')).toBe('won')
    await later('webhook_events', 4.9 * 60_000)
    expect(await store.claim('evt_1', 'c')).toBe('in_flight')
    await later('webhook_events', 0.2 * 60_000)
    expect(await store.claim('evt_1', 'c')).toBe('won')
  })

  it('does not let a delivery that took too long release the claim of the next one', async () => {
    await store.claim('evt_1', 'slow')
    await later('webhook_events', 6 * 60_000)
    await store.claim('evt_1', 'next')
    await store.releaseClaim('evt_1', 'slow')
    expect(await store.claim('evt_1', 'third')).toBe('in_flight')
  })

  it('does not run a finished event again after a release', async () => {
    await store.claim('evt_1', 'a')
    await store.markProcessed('evt_1')
    await store.releaseClaim('evt_1', 'a')
    expect(await store.claim('evt_1', 'b')).toBe('processed')
  })

  it('takes another time to wait, and refuses one that makes no sense', async () => {
    const patient = dbWebhookEvents(db, { claimMs: 60 * 60_000 })
    await patient.claim('evt_1', 'a')
    await later('webhook_events', 59 * 60_000)
    expect(await patient.claim('evt_1', 'b')).toBe('in_flight')
    await later('webhook_events', 2 * 60_000)
    expect(await patient.claim('evt_1', 'b')).toBe('won')
    for (const claimMs of [0, -1, 1.5, Number.NaN]) expect(() => dbWebhookEvents(db, { claimMs })).toThrow('claimMs')
  })
})

describe('two webhook addresses', () => {
  const [shop, admin, unnamed] = [dbWebhookEvents(db, { name: 'shop' }), dbWebhookEvents(db, { name: 'admin' }), dbWebhookEvents(db)]

  it('each get an event that has the same ID', async () => {
    for (const store of [shop, admin, unnamed]) {
      expect(await store.claim('evt_1', 'a')).toBe('won')
      await store.markProcessed('evt_1')
      expect(await store.claim('evt_1', 'b')).toBe('processed')
    }
    expect(await shop.claim('evt_2', 'a')).toBe('won')
    expect(await admin.claim('evt_2', 'a')).toBe('won')
    await shop.releaseClaim('evt_2', 'a')
    expect(await admin.claim('evt_2', 'b')).toBe('in_flight')
    expect(await shop.claim('evt_2', 'b')).toBe('won')
  })

  it('keep the events that were saved without a name', async () => {
    await db.execute(sql`INSERT INTO webhook_events (event_id, processed_at) VALUES ('evt_old', now())`)
    expect(await unnamed.claim('evt_old', 'a')).toBe('processed')
  })

  it('can not have a name that runs into the ID', () => {
    for (const name of ['', 'a:b', 'a b']) expect(() => dbWebhookEvents(db, { name })).toThrow('name')
  })
})

describe('dbIntents', () => {
  const store = dbIntents(db)
  const charge = { amount: 1250n, currency: 'EUR' }

  it('gives a charge to one caller, and tells the others where it stands', async () => {
    expect(await store.claimIntent('order-1', charge)).toBe('won')
    expect(await store.claimIntent('order-1', charge)).toEqual({ status: 'pending', ...charge, providerRef: null })
    await store.recordProviderRef('order-1', 'pi_1')
    await store.recordProviderRef('order-1', 'pi_2')
    expect(await store.claimIntent('order-1', charge)).toEqual({ status: 'pending', ...charge, providerRef: 'pi_1' })
    await store.markIntentSettled('order-1')
    expect(await store.claimIntent('order-1', charge)).toEqual({ status: 'settled', ...charge, providerRef: 'pi_1' })
    expect(await db.select().from(chargeIntents)).toMatchObject([{ chargeKey: 'order-1', ...charge, status: 'settled', providerRef: 'pi_1' }])
  })

  it('never calls another amount or currency paid', async () => {
    const ask = vi.fn()
    const settle = (request: { amount: bigint; currency: string }) => settleCharge({ chargeKey: 'order-1', ...request }, {
      provider: { charge: ask } as unknown as PaymentProvider, ledger: {} as LedgerSeam, db, intentStore: store,
    })
    await store.claimIntent('order-1', charge)
    const others = [{ amount: 1251n, currency: 'EUR' }, { amount: 1250n, currency: 'USD' }]
    // The first charge may still be paid, so nobody should charge again.
    for (const other of others) await expect(settle(other)).rejects.toMatchObject({ code: 'CHARGE_INTENT_PENDING' })
    await store.markIntentSettled('order-1')
    for (const other of others) await expect(settle(other)).rejects.toMatchObject({ code: 'CHARGE_CONFLICT', context: { chargeKey: 'order-1', ...charge } })
    expect(await settle(charge)).toMatchObject({ kind: 'settled', ...charge })
    expect(ask).not.toHaveBeenCalled()
  })

  it('lists the charges that are open for longer, the newest first', async () => {
    await store.claimIntent('old', charge)
    await store.claimIntent('settled', charge)
    await store.markIntentSettled('settled')
    await later('charge_intents', 60_000)
    await store.claimIntent('newer', charge)
    await store.recordProviderRef('newer', 'pi_2')
    await later('charge_intents', 60_000)
    await store.claimIntent('new', charge)

    expect(await store.listUnsettledIntents(30_000)).toEqual([{ chargeKey: 'newer', ...charge, providerRef: 'pi_2' }, { chargeKey: 'old', ...charge }])
    expect(await store.listUnsettledIntents(90_000)).toEqual([{ chargeKey: 'old', ...charge }])
  })

  it('starts the list with the ones that nobody looked at, and has a limit', async () => {
    for (const key of ['a', 'b', 'c']) {
      await later('charge_intents', 60_000)
      await store.claimIntent(key, charge)
    }
    await db.execute(sql`UPDATE charge_intents SET checked_at = now() WHERE charge_key = 'c'`)
    const keys = async (options?: { limit: number }) => (await store.listUnsettledIntents(-1000, options)).map(({ chargeKey }) => chargeKey)
    expect(await keys()).toEqual(['b', 'a', 'c'])
    expect(await keys({ limit: 2 })).toEqual(['b', 'a'])
  })

  it('closes a charge that failed, and never one that is settled', async () => {
    await store.claimIntent('declined', charge)
    await store.markIntentFailed('declined')
    expect(await store.listUnsettledIntents(-1000)).toEqual([])
    expect(await store.claimIntent('declined', charge)).toMatchObject({ status: 'failed' })
    await store.markIntentSettled('declined') // the money came after all
    await store.markIntentFailed('declined')
    expect(await store.claimIntent('declined', charge)).toMatchObject({ status: 'settled' })
  })

  it('says when there is no such charge', async () => {
    await expect(store.recordProviderRef('nothing', 'pi_1')).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    await expect(store.markIntentSettled('nothing')).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    await expect(store.markIntentFailed('nothing')).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
  })
})

describe('reconcileOpenCharges', () => {
  const store = dbIntents(db)
  const booked: string[] = []
  const ledger: LedgerSeam = { appendEntry: async (_db, { key }) => { booked.push(key); return { appended: true } as never } }
  const asked: string[] = []
  const run = (resolve: (chargeKey: string) => ReturnType<ReconcileOpenChargesDeps<typeof billingSchema>['resolveChargeOutcome']>, options?: { limit?: number }, onError?: (error: unknown) => void) => {
    asked.length = 0
    return reconcileOpenCharges({ db, ledger, resolveChargeOutcome: ({ chargeKey }) => { asked.push(chargeKey); return resolve(chargeKey) }, ...(onError ? { onError } : {}) }, options)
  }
  const paid = { settled: true, providerRef: 'pi_1', amount: 1250n, currency: 'EUR' }
  /** Charges of 10 minutes, 20 minutes and so on. */
  const open = async (...keys: string[]) => {
    for (const key of keys) {
      await later('charge_intents', 10 * 60_000)
      await store.claimIntent(key, { amount: 1250n, currency: 'EUR' })
    }
    await later('charge_intents', 10 * 60_000)
    booked.length = 0
  }
  const status = async (key: string) => (await db.select().from(chargeIntents).where(eq(chargeIntents.chargeKey, key)))[0]?.status

  it('books what was paid, closes what failed, and leaves the rest open', async () => {
    await open('paid', 'failed', 'unknown', 'unpaid')
    const outcomes = { paid, failed: 'failed', unknown: null, unpaid: { ...paid, settled: false } } as const
    expect(await run(async (key) => outcomes[key as keyof typeof outcomes])).toBe(4)
    expect(booked).toEqual(['charge:paid'])
    expect(await Promise.all(['paid', 'failed', 'unknown', 'unpaid'].map(status))).toEqual(['settled', 'failed', 'pending', 'pending'])
  })

  it('saves what was paid, so that nobody hears of another amount', async () => {
    await open('order-1')
    await run(async () => ({ ...paid, amount: 1000n }))
    const settle = (amount: bigint) => settleCharge({ chargeKey: 'order-1', amount, currency: 'EUR' }, {
      provider: { charge: vi.fn() } as unknown as PaymentProvider, ledger, db, intentStore: store,
    })
    await expect(settle(1250n)).rejects.toMatchObject({ code: 'CHARGE_CONFLICT', context: { chargeKey: 'order-1', amount: 1000n, currency: 'EUR' } })
    expect(await settle(1000n)).toMatchObject({ kind: 'settled', amount: 1000n, providerRef: 'pi_1' })
  })

  it('tells about the charge, and leaves out what is too new', async () => {
    await open('old')
    await store.recordProviderRef('old', 'pi_1')
    await store.claimIntent('new', { amount: 1n, currency: 'EUR' })
    const seen: unknown[] = []
    await reconcileOpenCharges({ db, ledger, resolveChargeOutcome: async (charge) => { seen.push(charge); return null } })
    expect(seen).toEqual([{ chargeKey: 'old', amount: 1250n, currency: 'EUR', providerRef: 'pi_1', openSince: expect.any(Date) }])
  })

  it('goes on where the last run stopped, and takes a new crash before old charges', async () => {
    await open('1', '2', '3', '4')
    await run(async () => null, { limit: 2 })
    expect(asked).toEqual(['4', '3'])
    await run(async () => null, { limit: 1 })
    expect(asked).toEqual(['2'])
    await db.execute(sql`UPDATE charge_intents SET checked_at = checked_at - interval '5 minutes'`)
    await store.claimIntent('crash', { amount: 1250n, currency: 'EUR' })
    await later('charge_intents', 6 * 60_000)
    await run(async () => null)
    expect(asked).toEqual(['crash', '1', '4', '3', '2'])
    expect(await run(async () => null)).toBe(0) // each had its turn just now
  })

  it('asks once an hour after four hours', async () => {
    await open('old')
    await later('charge_intents', 4 * 60 * 60_000)
    expect(await run(async () => null)).toBe(1)
    await db.execute(sql`UPDATE charge_intents SET checked_at = checked_at - interval '59 minutes'`)
    expect(await run(async () => null)).toBe(0)
    await db.execute(sql`UPDATE charge_intents SET checked_at = checked_at - interval '2 minutes'`)
    expect(await run(async () => null)).toBe(1)
  })

  it('goes on with the others after an error, and reports it', async () => {
    await open('1', 'broken', '3')
    const onError = vi.fn()
    expect(await run(async (key) => { if (key === 'broken') throw new Error('no answer'); return paid }, undefined, onError)).toBe(3)
    expect(onError).toHaveBeenCalledExactlyOnceWith(new Error('no answer'), expect.objectContaining({ chargeKey: 'broken' }))
    expect(booked).toEqual(['charge:3', 'charge:1'])
    expect(await status('broken')).toBe('pending')

    const write = vi.spyOn(console, 'error').mockImplementation(() => {})
    await db.execute(sql`UPDATE charge_intents SET checked_at = NULL`)
    await run(async () => { throw new Error('no answer') })
    expect(write).toHaveBeenCalledExactlyOnceWith('Charge broken is still open', new Error('no answer'))
    write.mockRestore()
  })

  it('has only taken the charge that it was at when it is cut off', async () => {
    await open('1', '2')
    const cut = run(async () => { throw new Error('no answer') }, undefined, () => { throw new Error('cut off') })
    await expect(cut).rejects.toThrow('cut off')
    await run(async () => null)
    expect(asked).toEqual(['1'])
  })
})

describe('tables that exist already', () => {
  const COMMENTS = [
    sql`CREATE TABLE webhook_events (event_id text PRIMARY KEY, claimed_at timestamptz, claim_token text, processed_at timestamptz, note text)`,
    sql`CREATE TABLE charge_intents (charge_key text PRIMARY KEY, amount integer NOT NULL, currency text NOT NULL, status text NOT NULL,
      claimed_at timestamptz NOT NULL DEFAULT now())`,
  ]
  const drop = () => db.execute(sql`DROP TABLE IF EXISTS webhook_events, charge_intents`)
  beforeEach(async () => { await drop() })
  afterAll(async () => { await drop(); await pushSchema(db) })

  it('work when they are the ones that our comments describe', async () => {
    for (const table of COMMENTS) await db.execute(table)
    await pushSchema(db)
    expect(await db.select().from(webhookEvents)).toEqual([])
    expect(await db.select().from(chargeIntents)).toEqual([])
    expect(await dbWebhookEvents(db).claim('evt_1', 'a')).toBe('won')
    expect(await dbIntents(db).claimIntent('order-1', { amount: 1250n, currency: 'EUR' })).toBe('won')
    await dbIntents(db).recordProviderRef('order-1', 'pi_1')
  })

  it('can keep the claim token as a uuid', async () => {
    await db.execute(sql`CREATE TABLE webhook_events (event_id text PRIMARY KEY, claimed_at timestamptz, claim_token uuid, processed_at timestamptz)`)
    await pushSchema(db)
    const [store, token] = [dbWebhookEvents(db), crypto.randomUUID()]
    expect(await store.claim('evt_1', token)).toBe('won')
    await store.releaseClaim('evt_1', token)
    expect(await store.claim('evt_1', crypto.randomUUID())).toBe('won')
  })

  it('never lead to a second charge, whatever status they have', async () => {
    for (const table of COMMENTS) await db.execute(table)
    await pushSchema(db)
    const charge = vi.fn()
    for (const status of ['failed', 'succeeded', 'SETTLED', '']) {
      await db.execute(sql`INSERT INTO charge_intents (charge_key, amount, currency, status) VALUES (${'order ' + status}, 1250, 'EUR', ${status})`)
      const again = settleCharge({ chargeKey: 'order ' + status, amount: 1250n, currency: 'EUR' }, {
        provider: { charge } as unknown as PaymentProvider, ledger: {} as LedgerSeam, db, intentStore: dbIntents(db),
      })
      await expect(again).rejects.toMatchObject({ code: 'CHARGE_INTENT_PENDING' })
    }
    expect(charge).not.toHaveBeenCalled()
    await later('charge_intents', 60_000)
    expect((await dbIntents(db).listUnsettledIntents(0)).map(({ chargeKey }) => chargeKey).sort()).toEqual(['order ', 'order SETTLED', 'order succeeded'])
  })

  it.each([
    ['other columns', 'webhook_events', sql`(id text PRIMARY KEY, payload jsonb)`, 'event_id'],
    ['another type of ID', 'webhook_events', sql`(event_id uuid PRIMARY KEY, claimed_at timestamptz, claim_token text, processed_at timestamptz)`, 'uuid'],
    ['a column that we do not fill', 'webhook_events', sql`(event_id text PRIMARY KEY, claimed_at timestamptz, claim_token text, processed_at timestamptz, provider text NOT NULL)`, 'provider'],
    ['an ID that is not unique', 'webhook_events', sql`(event_id text, claimed_at timestamptz, claim_token text, processed_at timestamptz)`, 'ON CONFLICT'],
    ['charges that can not fail', 'charge_intents', sql`(charge_key text PRIMARY KEY, amount integer NOT NULL, currency text NOT NULL,
      status text NOT NULL CHECK (status IN ('pending', 'settled')), claimed_at timestamptz NOT NULL)`, 'check constraint'],
  ] as const)('are refused with %s, and stay as they were', async (_what, name, columns, reason) => {
    await db.execute(sql`CREATE TABLE ${sql.identifier(name)} ${columns}`)
    const look = async () => (await db.execute(sql`SELECT column_name FROM information_schema.columns WHERE table_name = ${name} ORDER BY 1`)).rows
    const before = await look()
    await expect(pushSchema(db)).rejects.toMatchObject({ code: 'BILLING_MIGRATE', message: expect.stringContaining(reason) })
    expect(await look()).toEqual(before)
    expect((await db.execute(sql`SELECT * FROM ${sql.identifier(name)}`)).rows).toEqual([])
  })
})

it('takes a database, and no transaction that could undo what it saves', () => {
  const neonHttp = db as Database<typeof billingSchema>
  expect(Object.keys(dbIntents(neonHttp))).toHaveLength(5)
  const compiles = () => db.transaction(async (tx) => {
    // @ts-expect-error a transaction
    dbWebhookEvents(tx)
    // @ts-expect-error a transaction
    dbIntents(tx)
  })
  expect(compiles).toBeTypeOf('function')
})
