// Runs the timer of the README on a database, against a Stripe that knows some payments.
import { readFileSync } from 'node:fs'
import { createPgliteClient } from '@openprim/db/pglite'
import type { Ledger } from '@openprim/ledger'
import { sql } from 'drizzle-orm'
import type Stripe from 'stripe'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { stripe as stripePayments } from '../stripe.js'
import { billingSchema, chargeIntents, dbIntents, dbWebhookEvents, pushSchema } from './index.js'
import { stripeShop } from './readme-example.js'

const db = createPgliteClient({ schema: billingSchema })
beforeAll(async () => { await pushSchema(db) })
beforeEach(async () => { await db.execute(sql`TRUNCATE webhook_events, charge_intents`) })
afterAll(async () => { await db.$client.close() })
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

describe('the timer of the README', () => {
  it('is the code that is tested here', () => {
    const [imports, timer] = [...read('./readme-example.ts').matchAll(/^ *\/\/ README\n([\s\S]*?)^ *\/\/ README end\n/gm)].map((match) => match[1]!)
    const example = `${imports!.replace("'./index.js'", "'@openprim/billing/store-db'")}\n${timer!.replace(/^ {2}/gm, '')}`
    expect(read('../../README.md')).toContain(`\`\`\`ts\n${example}\`\`\`\n`)
  })

  it('books what was paid, and ends what nobody can pay any more', async () => {
    const status: Record<string, Stripe.PaymentIntent.Status> = {
      paid: 'succeeded', 'paid long ago': 'succeeded', canceled: 'canceled', new: 'requires_payment_method', left: 'requires_payment_method',
      'bank transfer': 'processing', voucher: 'requires_action', 'left at the bank': 'requires_action',
    }
    const action: Record<string, string> = { voucher: 'oxxo_display_details', 'left at the bank': 'alipay_handle_redirect' }
    const keys = Object.keys(status)
    const payment = (key: string) => ({
      id: `pi_${keys.indexOf(key)}`, status: status[key], amount: 1250, amount_received: 1250, currency: 'eur', client_secret: 'pi_secret',
      metadata: { chargeKey: key }, next_action: status[key] === 'requires_action' ? { type: action[key] } : null,
    })
    const keyOf = (id: string) => keys[Number(id.slice(3))]!
    const cancel = vi.fn(async (id: string) => { status[keyOf(id)] = 'canceled'; return payment(keyOf(id)) })
    const stripe = { refunds: { list: async () => ({ data: [], has_more: false }) }, paymentIntents: {
      cancel,
      retrieve: async (id: string) => payment(keyOf(id)),
      search: async ({ query }: { query: string }) => {
        const key = query.match(/^metadata\['chargeKey'\]:'(.+)'$/)![1]!
        return { data: key in status ? [payment(key)] : [] }
      },
    } } as unknown as Stripe
    const booked: unknown[] = []
    const ledger: Ledger = { append: async ({ key, delta, currency }) => { booked.push([key, delta, currency]); return { inserted: true, id: null } } }

    const old = ['paid long ago', 'left', 'bank transfer', 'voucher', 'left at the bank', 'never sent']
    for (const key of [...Object.keys(status), 'never sent', 'crashed']) {
      await dbIntents(db).claimIntent(key, { amount: 1250n, currency: 'EUR' })
      await db.execute(sql`UPDATE charge_intents SET claimed_at = now() - ${old.includes(key) ? '25 hours' : '10 minutes'}::interval WHERE charge_key = ${key}`)
    }
    const payments = stripePayments({ secretKey: 'sk_test_1', webhookSecret: 'whsec_1', stripe })
    expect(await stripeShop({ db, ledger, stripe, payments }).finishOpenCharges()).toBe(10)

    const saved = Object.fromEntries((await db.select().from(chargeIntents)).map((row) => [row.chargeKey, row.status]))
    expect(saved).toEqual({
      paid: 'settled', 'paid long ago': 'settled', canceled: 'failed', left: 'failed', 'left at the bank': 'failed', 'never sent': 'failed',
      new: 'pending', 'bank transfer': 'pending', voucher: 'pending', crashed: 'pending',
    })
    expect(cancel.mock.calls.flat().map(keyOf).sort()).toEqual(['left', 'left at the bank'])
    expect(booked).toHaveLength(2)
    expect(booked).toContainEqual(['charge:paid', 1250n, 'EUR'])
  })
})

it('finds events that never finished, and deletes the ones that are finished for long', async () => {
  const [unfinished, cleanUp] = [...read('../../README.md').matchAll(/```sql\n([\s\S]*?)```/g)].map((match) => match[1]!)
  const store = dbWebhookEvents(db)
  for (const id of ['done', 'done long ago', 'failed', 'crashed', 'running', 'stripe:settlement:pi_1']) await store.claim(id, id)
  await dbWebhookEvents(db, { name: 'shop' }).claim('failed', 'failed')
  await dbWebhookEvents(db, { name: 'shop' }).releaseClaim('failed', 'failed')
  await store.markProcessed('done')
  await store.markProcessed('done long ago')
  await store.releaseClaim('failed', 'failed')
  await store.releaseClaim('stripe:settlement:pi_1', 'stripe:settlement:pi_1') // you rejected this payment
  await db.execute(sql`UPDATE webhook_events SET claimed_at = now() - interval '6 minutes' WHERE event_id = 'crashed'`)
  await db.execute(sql`UPDATE webhook_events SET processed_at = now() - interval '91 days' WHERE event_id = 'done long ago'`)
  const ids = async (query: string) => (await db.execute(sql.raw(query))).rows.map((row) => row.event_id).sort()
  expect(await ids(unfinished!)).toEqual(['crashed', 'failed', 'shop:failed'])
  await db.execute(sql.raw(cleanUp!))
  expect(await ids('SELECT event_id FROM webhook_events')).toEqual(['crashed', 'done', 'failed', 'running', 'shop:failed', 'stripe:settlement:pi_1'])
})
