import type { Database } from '@openprim/db'
import { createPgliteClient } from '@openprim/db/pglite'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { billingSchema, chargeIntents, dbIntents, dbWebhookEvents, pushSchema, webhookEvents } from './index.js'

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

describe('dbIntents', () => {
  const store = dbIntents(db)
  const charge = { amount: 1250, currency: 'EUR' }

  it('gives a charge to one caller, and tells the others where it stands', async () => {
    expect(await store.claimIntent('order-1', charge)).toBe('won')
    expect(await store.claimIntent('order-1', charge)).toBe('pending')
    await store.recordProviderRef('order-1', 'pi_1')
    expect(await store.claimIntent('order-1', charge)).toBe('pending')
    await store.markIntentSettled('order-1')
    expect(await store.claimIntent('order-1', charge)).toBe('settled')
    expect(await db.select().from(chargeIntents)).toMatchObject([{ chargeKey: 'order-1', ...charge, status: 'settled', providerRef: 'pi_1' }])
  })

  it('never calls another amount or currency paid', async () => {
    await store.claimIntent('order-1', charge)
    const others = [{ amount: 1251, currency: 'EUR' }, { amount: 1250, currency: 'USD' }]
    for (const other of others) await expect(store.claimIntent('order-1', other)).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    await store.markIntentSettled('order-1')
    for (const other of others) await expect(store.claimIntent('order-1', other)).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
  })

  it('lists the charges that are open for longer, the oldest first', async () => {
    await store.claimIntent('old', charge)
    await store.claimIntent('settled', charge)
    await store.markIntentSettled('settled')
    await later('charge_intents', 60_000)
    await store.claimIntent('newer', charge)
    await store.recordProviderRef('newer', 'pi_2')
    await later('charge_intents', 60_000)
    await store.claimIntent('new', charge)

    expect(await store.listUnsettledIntents(30_000)).toEqual([{ chargeKey: 'old', ...charge }, { chargeKey: 'newer', ...charge, providerRef: 'pi_2' }])
    expect(await store.listUnsettledIntents(90_000)).toEqual([{ chargeKey: 'old', ...charge }])
  })

  it('says when there is no such charge', async () => {
    await expect(store.recordProviderRef('nothing', 'pi_1')).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    await expect(store.markIntentSettled('nothing')).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
  })
})

it('works with the tables that our comments used to describe', async () => {
  await db.execute(sql`DROP TABLE webhook_events, charge_intents`)
  await db.execute(sql`CREATE TABLE webhook_events (event_id text PRIMARY KEY, claimed_at timestamptz, claim_token text, processed_at timestamptz, note text)`)
  await db.execute(sql`CREATE TABLE charge_intents (charge_key text PRIMARY KEY, amount integer NOT NULL, currency text NOT NULL, status text NOT NULL,
    provider_ref text, claimed_at timestamptz NOT NULL DEFAULT now())`)
  await pushSchema(db)
  expect(await dbWebhookEvents(db).claim('evt_1', 'a')).toBe('won')
  expect(await dbIntents(db).claimIntent('order-1', { amount: 1250, currency: 'EUR' })).toBe('won')
  expect(await db.select().from(webhookEvents).where(eq(webhookEvents.eventId, 'evt_1'))).toHaveLength(1)
})

it('takes a database, and no transaction that could undo what it saves', () => {
  const neonHttp = db as Database<typeof billingSchema>
  expect(Object.keys(dbIntents(neonHttp))).toHaveLength(4)
  const compiles = () => db.transaction(async (tx) => {
    // @ts-expect-error a transaction
    dbWebhookEvents(tx)
    // @ts-expect-error a transaction
    dbIntents(tx)
  })
  expect(compiles).toBeTypeOf('function')
})
