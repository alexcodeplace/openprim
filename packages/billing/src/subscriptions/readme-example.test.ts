// Runs the first example of "Subscriptions" in the README, against a Stripe that keeps its subscriptions.
import { readFileSync } from 'node:fs'
import { ledgerEntries } from '@openprim/ledger'
import { expect, it, vi } from 'vitest'
import type { ProviderEvent } from '../index.js'
import { planShop } from './readme-example.js'
import { PRICE, stripeWorld } from './worlds.test-support.js'

const fake = vi.hoisted(() => ({ client: {} as object }))
vi.mock('stripe', () => ({ default: class { constructor() { return fake.client } } }))

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

it('is the code of the README', () => {
  const [imports, body] = [...read('./readme-example.ts').matchAll(/^ *\/\/ README\n([\s\S]*?)^ *\/\/ README end\n/gm)].map((match) => match[1]!)
  const example = `${imports!}\n${body!.replace(/^ {2}/gm, '')}`
    .replace("'../index.js'", "'@openprim/billing'").replace("'../stripe.js'", "'@openprim/billing/stripe'").replace("'../store-db/index.js'", "'@openprim/billing/store-db'")
    .replace("'./index.js'", "'@openprim/billing/subscriptions'").replace("'./stripe.js'", "'@openprim/billing/subscriptions/stripe'")
  expect(read('../../README.md')).toContain(`\`\`\`ts\n${example}\`\`\`\n`)
})

it('gives a team its plan when it has paid, and takes it away after a refund', async () => {
  const world = stripeWorld()
  fake.client = Object.assign(world.client, { webhooks: { constructEventAsync: async (raw: string) => JSON.parse(raw) as unknown } })
  const { db, plans, subscribe, webhook } = await planShop({ env: { STRIPE_SECRET_KEY: 'sk_test_1', STRIPE_WEBHOOK_SECRET: 'whsec_1', STRIPE_PRICE_PRO: world.prices.pro } })
  const send = async (event: ProviderEvent) => {
    const { raw } = event as Extract<ProviderEvent, { kind: 'other' }>
    return (await webhook(new Request('https://app.example/stripe', { method: 'POST', body: JSON.stringify(raw), headers: { 'stripe-signature': 'signed' } }))).status
  }

  const ref = world.agree((await subscribe('team-1')).url)
  expect(await send(world.news(ref))).toBe(200)
  expect((await plans.planOf(db, 'team-1')).plan).toBe('free')

  const payment = world.pay(ref)
  expect(await send(world.paid(payment))).toBe(200)
  const { plan, until } = await plans.planOf(db, 'team-1')
  expect(plan).toBe('pro')
  // The end of the month that is paid, and three days for a card that is refused at first.
  expect(until!.getTime()).toBe((world.subs.get(ref)!.items.data[0]!.current_period_end + 3 * 24 * 60 * 60) * 1000)

  expect(await send(world.sendBack(payment, PRICE))).toBe(200)
  expect((await plans.planOf(db, 'team-1')).plan).toBe('free')
  expect((await db.select().from(ledgerEntries)).reduce((sum, { delta }) => sum + delta, 0n)).toBe(0n)
  await db.$client.close()
})
