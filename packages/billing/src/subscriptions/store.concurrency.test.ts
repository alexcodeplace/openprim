import { dbLedger, ledgerEntries } from '@openprim/ledger'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { startPg } from '../pg-harness.js'
import { dbSubscriptions, isSubscriptionError, pushSchema, type Subscription, type SubscriptionProvider } from './index.js'
import { daysFromNow, pages, paypalWorld, PRICE, stripeWorld, type World } from './worlds.test-support.js'

let pg: Awaited<ReturnType<typeof startPg>>
beforeAll(async () => {
  pg = await startPg()
  await pg.pool.query('CREATE TABLE app_plans (owner text PRIMARY KEY, plan text, until timestamptz)')
}, 120_000)
afterAll(async () => { await pg?.stop() }, 30_000)
beforeEach(async () => {
  await pushSchema(pg.db)
  await pg.pool.query('TRUNCATE billing_subscriptions, billing_subscription_owners, ledger_entries, app_plans')
})

const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms) })
const times = <T>(count: number, work: (index: number) => Promise<T>) => Promise.all(Array.from({ length: count }, (_, index) => work(index)))
const booked = async () => (await pg.db.select({ delta: ledgerEntries.delta }).from(ledgerEntries)).map(({ delta }) => delta).sort((a, b) => Number(a - b))

function shop(world: World, provider: Partial<SubscriptionProvider> = {}) {
  const changes: Subscription[] = []
  const subscriptions = dbSubscriptions(pg.db, {
    provider: { ...world.provider, ...provider },
    ledger: dbLedger(pg.db),
    onProblem: () => {},
    onChange: async (tx, subscription) => {
      changes.push(subscription)
      await tx.execute(sql`INSERT INTO app_plans (owner, plan, until) VALUES (${subscription.owner}, ${subscription.active ? subscription.plan : null}, ${subscription.activeUntil?.toISOString() ?? null}::timestamptz)
        ON CONFLICT (owner) DO UPDATE SET plan = excluded.plan, until = excluded.until`)
    },
  })
  return { subscriptions, changes }
}
const appPlan = async () => (await pg.pool.query<{ plan: string | null }>('SELECT plan FROM app_plans')).rows.map(({ plan }) => plan)

it('creates its tables when ten servers start at the same moment', async () => {
  for (let round = 0; round < 5; round++) {
    await pg.pool.query('DROP TABLE billing_subscriptions, billing_subscription_owners')
    await times(10, () => pushSchema(pg.db))
  }
})

it('gives ten clicks at once the same page', async () => {
  const world = stripeWorld()
  const { subscriptions } = shop(world, { start: async (request) => { await pause(300); return world.provider.start(request) } })
  const started = await times(10, () => subscriptions.start({ owner: 'team-1', plan: 'pro', ...pages }))
  expect(new Set(started.map(({ url }) => url)).size).toBe(1)
  expect(world.starts).toHaveLength(1)
})

it('leaves one page open when somebody clicks on two plans at once', async () => {
  const world = stripeWorld()
  const { subscriptions } = shop(world)
  const started = await Promise.all(['pro', 'team'].map((plan) => subscriptions.start({ owner: 'team-1', plan, ...pages })))
  const usable = started.filter(({ url }) => { try { world.agree(url); return true } catch { return false } })
  expect(usable).toHaveLength(1)
})

it('lets another click take over when the first one is stuck', async () => {
  const world = stripeWorld()
  let calls = 0
  let wake = () => {}
  const stuck = new Promise<void>((resolve) => { wake = resolve })
  const { subscriptions } = shop(world, { start: async (request) => { if (++calls === 1) await stuck; return world.provider.start(request) } })
  const first = subscriptions.start({ owner: 'team-1', plan: 'pro', ...pages })
  while (calls === 0) await pause(10)
  await pg.pool.query("UPDATE billing_subscriptions SET created_at = created_at - interval '1 minute'")
  const second = await subscriptions.start({ owner: 'team-1', plan: 'pro', ...pages })
  wake()
  expect(await first).toEqual(second)
})

it.each([['Stripe', stripeWorld], ['PayPal', paypalWorld]] as const)('books and tells once when a message of %s comes twenty times at once', async (_name, worldFrom) => {
  const world = worldFrom()
  const { subscriptions, changes } = shop(world)
  const { url } = await subscriptions.start({ owner: 'team-1', plan: 'pro', ...pages })
  const ref = world.agree(url)
  const event = world.paid(world.pay(ref))
  await times(20, () => subscriptions.handle(event))
  expect(changes).toHaveLength(1)
  expect(await appPlan()).toEqual(['pro'])
  expect(await booked()).toEqual([PRICE])
})

it('never saves an old answer over a newer one', async () => {
  const world = stripeWorld()
  let slow: Promise<void> | undefined
  const read: SubscriptionProvider['read'] = async (...request) => {
    const wait = slow
    slow = undefined
    const answer = await world.provider.read(...request)
    await wait
    return answer
  }
  const { subscriptions, changes } = shop(world, { read })
  const { url } = await subscriptions.start({ owner: 'team-1', plan: 'pro', ...pages })
  const ref = world.agree(url)
  const payment = world.pay(ref)
  await subscriptions.handle(world.paid(payment))

  // The provider says "active", and this answer is on its way for long.
  let arrive = () => {}
  slow = new Promise<void>((resolve) => { arrive = resolve })
  const late = subscriptions.handle(world.news(ref))
  while (slow) await pause(10)
  await subscriptions.handle(world.sendBack(payment, PRICE))
  expect(changes.at(-1)).toMatchObject({ active: false })
  const told = changes.length
  arrive()
  await late
  expect(changes.slice(told).every(({ active }) => !active)).toBe(true)
  expect(await subscriptions.get('team-1')).toMatchObject({ active: false, status: 'ended' })
  expect(await appPlan()).toEqual([null])
})

it('counts parts of a refund that come at the same moment', async () => {
  const world = paypalWorld()
  const { subscriptions, changes } = shop(world)
  const { url } = await subscriptions.start({ owner: 'team-1', plan: 'pro', ...pages })
  const ref = world.agree(url)
  const payment = world.pay(ref)
  await subscriptions.handle(world.paid(payment))
  const parts = Array.from({ length: 5 }, () => world.sendBack(payment, PRICE / 5n))
  await times(5, (index) => subscriptions.handle(parts[index]!))
  expect(changes.at(-1)).toMatchObject({ active: false })
  expect(world.hasEnded(ref)).toBe(true)
  expect(await booked()).toEqual([...Array.from({ length: 5 }, () => -PRICE / 5n), PRICE])
})

it('gives an owner what goes on when two payments come at once', async () => {
  const paypal = paypalWorld()
  const stripe = stripeWorld(daysFromNow(-10))
  const first = shop(paypal)
  const second = shop(stripe)
  const one = paypal.agree((await first.subscriptions.start({ owner: 'team-1', plan: 'pro', ...pages })).url)
  const paidOne = paypal.paid(paypal.pay(one))
  await first.subscriptions.handle(paidOne)
  await first.subscriptions.cancel({ owner: 'team-1' })
  const two = stripe.agree((await second.subscriptions.start({ owner: 'team-1', plan: 'team', ...pages })).url)
  const paidTwo = stripe.paid(stripe.pay(two))
  await Promise.all([...Array.from({ length: 5 }, () => first.subscriptions.handle(paidOne)), ...Array.from({ length: 5 }, () => second.subscriptions.handle(paidTwo))])
  expect(await appPlan()).toEqual(['team'])
  expect(await booked()).toEqual([PRICE, PRICE])
})

it('undoes what the app wrote when the app throws', async () => {
  const world = stripeWorld()
  const { subscriptions } = shop(world)
  const broken = dbSubscriptions(pg.db, {
    provider: world.provider, ledger: dbLedger(pg.db),
    onChange: async (tx, { owner }) => {
      await tx.execute(sql`INSERT INTO app_plans (owner, plan) VALUES (${owner}, 'half')`)
      throw new Error('no such plan')
    },
  })
  const ref = world.agree((await broken.start({ owner: 'team-1', plan: 'pro', ...pages })).url)
  const event = world.paid(world.pay(ref))
  await expect(broken.handle(event)).rejects.toThrow('no such plan')
  expect(await appPlan()).toEqual([])
  expect(await booked()).toEqual([PRICE])
  await subscriptions.handle(event)
  expect(await appPlan()).toEqual(['pro'])
})

it('shares the work between two timers', async () => {
  const world = stripeWorld()
  let reads = 0
  const { subscriptions } = shop(world, { readStart: async (ref) => { reads++; await pause(20); return world.provider.readStart(ref) } })
  for (let index = 0; index < 10; index++) await subscriptions.start({ owner: `team-${index}`, plan: 'pro', ...pages })
  await pg.pool.query("UPDATE billing_subscriptions SET checked_at = now() - interval '2 days'")
  const taken = await times(3, () => subscriptions.check())
  expect(taken.reduce((sum, count) => sum + count, 0)).toBe(10)
  expect(reads).toBe(10)
})

it.each([['Stripe', stripeWorld], ['PayPal', paypalWorld]] as const)('cancels once at %s when ten clicks come at once', async (_name, worldFrom) => {
  const world = worldFrom()
  const { subscriptions } = shop(world)
  const ref = world.agree((await subscriptions.start({ owner: 'team-1', plan: 'pro', ...pages })).url)
  await subscriptions.handle(world.paid(world.pay(ref)))
  const alsoSave = () => [sql`INSERT INTO app_plans (owner, plan) VALUES (gen_random_uuid()::text, 'canceled')`]
  const results = await times(10, () => subscriptions.cancel({ owner: 'team-1', alsoSave }))
  expect(results.filter(({ canceled }) => canceled)).toHaveLength(1)
  expect((await appPlan()).filter((plan) => plan === 'canceled')).toHaveLength(1)
  expect((await subscriptions.cancel({ owner: 'team-1', alsoSave })).canceled).toBe(false)
})

it('answers a start and a cancel at the same moment', async () => {
  const world = stripeWorld()
  const { subscriptions } = shop(world)
  const ref = world.agree((await subscriptions.start({ owner: 'team-1', plan: 'pro', ...pages })).url)
  world.pay(ref)
  const results = await Promise.allSettled([
    subscriptions.start({ owner: 'team-1', plan: 'team', ...pages }),
    subscriptions.cancel({ owner: 'team-1' }),
    subscriptions.refresh('team-1'),
  ])
  for (const result of results) if (result.status === 'rejected') expect(isSubscriptionError(result.reason, 'ALREADY_SUBSCRIBED')).toBe(true)
  expect(world.starts).toHaveLength(1)
  expect(world.hasEnded(ref)).toBe(false)
  expect((await subscriptions.get('team-1'))!.active).toBe(true)
})
