// The same rules against a Stripe and a PayPal that keep their subscriptions.
import type { Ledger } from '@openprim/ledger'
import { pglite } from '@openprim/db/pglite'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { isUnsupportedOperation } from '../errors.js'
import { billingSubscriptions, dbSubscriptions, isSubscriptionError, planPrices, pushSchema, subscriptionSchema, type Subscription, type SubscriptionBefore, type SubscriptionOptions, type SubscriptionProblem } from './index.js'
import { DAY, daysFromNow, pages, paypalWorld, PRICE, stripeWorld, type World } from './worlds.test-support.js'

const db = pglite(subscriptionSchema)
beforeAll(async () => {
  await pushSchema(db)
  await pushSchema(db) // a second time changes nothing
})
beforeEach(async () => { await db.execute(sql`TRUNCATE billing_subscriptions, billing_subscription_owners`) })
afterAll(async () => { await db.$client.close() })

type Schema = typeof subscriptionSchema

function shop(world: World, options: Partial<SubscriptionOptions<Schema>> = {}) {
  const booked = new Map<string, bigint>()
  const changes: Subscription[] = []
  const befores: SubscriptionBefore[] = []
  const problems: SubscriptionProblem[] = []
  const ledger: Ledger = { append: async ({ key, delta }) => {
    if (booked.has(key)) return { inserted: false, id: null }
    booked.set(key, delta)
    return { inserted: true, id: null }
  } }
  const subscriptions = dbSubscriptions(db, {
    provider: world.provider, ledger, onChange: (_tx, subscription, before) => { changes.push(subscription); befores.push(before) }, onProblem: (problem) => { problems.push(problem) }, ...options,
  })
  const subscribe = async (owner = 'team-1', plan = 'pro') => {
    const { url } = await subscriptions.start({ owner, plan, ...pages })
    const ref = world.agree(url)
    const payment = world.pay(ref)
    await subscriptions.handle(world.paid(payment))
    return { ref, payment }
  }
  /** The time of the last check is long ago. */
  const check = async () => {
    await db.execute(sql`UPDATE billing_subscriptions SET checked_at = now() - interval '2 days'`)
    return subscriptions.check({ onError: (error) => { throw error } })
  }
  return { subscriptions, subscribe, check, booked: () => [...booked.values()], changes, befores, problems, last: () => changes.at(-1) }
}

const near = (date: Date | null | undefined, days: number) => {
  expect(date).toBeInstanceOf(Date)
  expect(Math.abs(date!.getTime() - daysFromNow(days).getTime())).toBeLessThan(60_000)
}

describe.each([['Stripe', stripeWorld], ['PayPal', paypalWorld]] as const)('subscriptions at %s', (name, worldFrom) => {
  it('starts one, and tells the app once when it is paid', async () => {
    const world = worldFrom()
    const { subscriptions, booked, changes } = shop(world)
    const { url } = await subscriptions.start({ owner: 'team-1', plan: 'pro', seats: 3, ...pages })
    expect(await subscriptions.get('team-1')).toBeNull()

    const ref = world.agree(url)
    await subscriptions.handle(world.news(ref))
    expect(await subscriptions.get('team-1')).toMatchObject({ status: 'agreed', active: false, paidUntil: null })
    expect(changes).toEqual([])

    const paid = world.paid(world.pay(ref))
    expect(await subscriptions.handle(paid)).toBe(true)
    expect(await subscriptions.handle(paid)).toBe(true)
    await subscriptions.handle(world.news(ref))
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({ owner: 'team-1', plan: 'pro', active: true, seats: 3, status: 'active', endsAt: null, providerRef: ref })
    near(changes[0]!.paidUntil, 30)
    near(changes[0]!.activeUntil, 33)
    expect(await subscriptions.get('team-1')).toEqual(changes[0])
    expect(booked()).toEqual([PRICE])
  })

  it('gives the same page to a second click, and another one for another plan', async () => {
    const world = worldFrom()
    const { subscriptions } = shop(world)
    const first = await subscriptions.start({ owner: 'team-1', plan: 'pro', ...pages })
    expect(await subscriptions.start({ owner: 'team-1', plan: 'pro', ...pages })).toEqual(first)
    expect(world.starts).toHaveLength(1)
    const second = await subscriptions.start({ owner: 'team-1', plan: 'team', ...pages })
    expect(second.url).not.toBe(first.url)
    expect(await subscriptions.start({ owner: 'team-2', plan: 'pro', ...pages })).not.toEqual(first)
  })

  it('refuses a second one from the moment the buyer agreed, before it is paid and before any message', async () => {
    const world = worldFrom()
    const { subscriptions } = shop(world)
    const { url } = await subscriptions.start({ owner: 'team-1', plan: 'pro', ...pages })
    const ref = world.agree(url)
    const again = (plan: string) => subscriptions.start({ owner: 'team-1', plan, ...pages }).catch((error: unknown) => isSubscriptionError(error, 'ALREADY_SUBSCRIBED'))
    expect(await again('pro')).toBe(true)
    expect(await again('team')).toBe(true)
    world.pay(ref)
    expect(await again('team')).toBe(true)
    expect(world.starts).toHaveLength(1)
  })

  it('ends the plan and the subscription after a refund of the whole last payment', async () => {
    const world = worldFrom()
    const { subscriptions, subscribe, last, booked, problems, changes } = shop(world)
    const { ref, payment } = await subscribe()
    await subscriptions.handle(world.sendBack(payment, PRICE))
    expect(last()).toMatchObject({ plan: 'pro', active: false })
    expect(last()!.paidUntil!.getTime()).toBeLessThanOrEqual(Date.now() + 5_000)
    expect(world.hasEnded(ref)).toBe(true)
    expect(booked()).toEqual([PRICE, -PRICE])

    // A payment that was on its way brings nothing back. It is booked, and a person hears of it.
    const told = changes.length
    await subscriptions.handle(world.paid(world.pay(ref)))
    expect(changes.slice(told).every(({ active }) => !active)).toBe(true)
    expect((await subscriptions.get('team-1'))!.active).toBe(false)
    expect(booked()).toEqual([PRICE, -PRICE, PRICE])
    expect(problems.map(({ kind }) => kind)).toEqual(['payment_after_end'])

    // Whoever decides to start again can.
    const { url } = await subscriptions.start({ owner: 'team-1', plan: 'pro', ...pages })
    const next = world.agree(url)
    await subscriptions.handle(world.paid(world.pay(next)))
    expect(last()).toMatchObject({ active: true, providerRef: next })
  })

  it('counts several refunds together, and lets a part change nothing', async () => {
    const world = worldFrom()
    const { subscriptions, subscribe, last, changes, booked } = shop(world)
    const { ref, payment } = await subscribe()
    await subscriptions.handle(world.sendBack(payment, 400n))
    await subscriptions.handle(world.sendBack(payment, 300n))
    expect(changes).toHaveLength(1)
    expect(world.hasEnded(ref)).toBe(false)
    const rest = world.sendBack(payment, 300n)
    await subscriptions.handle(rest)
    await subscriptions.handle(rest)
    expect(last()).toMatchObject({ active: false })
    expect(world.hasEnded(ref)).toBe(true)
    expect(booked()).toEqual([PRICE, -400n, -300n, -300n])
  })

  it('understands a refund whose payment it has not heard of', async () => {
    const world = worldFrom()
    const { subscriptions, booked } = shop(world)
    const { url } = await subscriptions.start({ owner: 'team-1', plan: 'pro', ...pages })
    const ref = world.agree(url)
    const payment = world.pay(ref)
    await subscriptions.handle(world.sendBack(payment, PRICE))
    await subscriptions.handle(world.paid(payment))
    expect(await subscriptions.get('team-1')).toMatchObject({ active: false })
    expect(world.hasEnded(ref)).toBe(true)
    expect([...booked()].sort()).toEqual([-PRICE, PRICE].sort())
  })

  it('lets a refund of an earlier payment change nothing', async () => {
    const world = worldFrom(daysFromNow(-30))
    const { subscriptions, subscribe, last, changes, booked } = shop(world)
    const { ref, payment } = await subscribe()
    await subscriptions.handle(world.paid(world.pay(ref)))
    near(last()!.paidUntil, 30)
    const told = changes.length
    await subscriptions.handle(world.sendBack(payment, PRICE))
    expect(changes).toHaveLength(told)
    expect(world.hasEnded(ref)).toBe(false)
    expect(booked().reduce((sum, part) => sum + part, 0n)).toBe(PRICE)
  })

  it('keeps people on an old price, and on one that nobody knows', async () => {
    const world = worldFrom()
    const { subscriptions, subscribe, changes, problems } = shop(world)
    const { ref } = await subscribe()
    world.setPrice(ref, world.prices.proOld)
    await subscriptions.handle(world.news(ref))
    expect(problems).toEqual([])
    world.setPrice(ref, world.prices.unknown)
    await subscriptions.handle(world.news(ref))
    await subscriptions.handle(world.news(ref))
    expect(await subscriptions.get('team-1')).toMatchObject({ plan: 'pro', active: true })
    expect(changes.every(({ plan, active }) => plan === 'pro' && active)).toBe(true)
    expect(problems.map(({ kind }) => kind)).toEqual(['unknown_price'])
  })

  it('waits some days for a late payment, ends the plan then, and brings it back with the money', async () => {
    const soon = worldFrom(daysFromNow(-31))
    const early = shop(soon)
    const { ref } = await early.subscribe()
    soon.fail(ref)
    await early.subscriptions.handle(soon.news(ref))
    expect(early.last()).toMatchObject({ status: 'late', active: true })
    near(early.last()!.paidUntil, -1)
    near(early.last()!.activeUntil, 2)

    const late = worldFrom(daysFromNow(-34))
    const { subscriptions, subscribe, last } = shop(late)
    const other = await subscribe('team-2')
    late.fail(other.ref)
    await subscriptions.handle(late.news(other.ref))
    expect(await subscriptions.get('team-2')).toMatchObject({ status: 'late', active: false })
    late.pay(other.ref)
    await subscriptions.handle(late.news(other.ref))
    expect(last()).toMatchObject({ owner: 'team-2', status: 'active', active: true })
  })

  it('tells the app when the days of grace are over, also when no message comes', async () => {
    const world = worldFrom(daysFromNow(-32))
    const { subscriptions, subscribe, check, last, changes } = shop(world)
    const { ref } = await subscribe()
    world.fail(ref)
    await subscriptions.handle(world.news(ref))
    expect(last()).toMatchObject({ active: true })
    // Two days pass.
    await db.execute(sql`UPDATE billing_subscriptions SET active_until = active_until - interval '2 days'`)
    await db.execute(sql`UPDATE billing_subscription_owners SET active_until = active_until - interval '2 days'`)
    await subscriptions.check()
    expect(last()).toMatchObject({ active: false })
    const told = changes.length
    await subscriptions.check()
    expect(changes).toHaveLength(told)
    // The provider has the last word: by its clock, the time is not over.
    await check()
    expect(last()).toMatchObject({ active: true })
  })

  it('finds with the timer what lost messages missed', async () => {
    const world = worldFrom()
    const { subscriptions, check, last, booked } = shop(world)
    const { url } = await subscriptions.start({ owner: 'team-1', plan: 'pro', ...pages })
    expect(await check()).toBe(1)
    const ref = world.agree(url)
    const payment = world.pay(ref)
    await check()
    expect(last()).toMatchObject({ active: true })
    expect(booked()).toEqual([PRICE])
    world.sendBack(payment, PRICE)
    await check()
    expect(last()).toMatchObject({ active: false })
    expect(world.hasEnded(ref)).toBe(true)
  })

  it('does not look at a subscription again too soon', async () => {
    const world = worldFrom()
    const { subscriptions, subscribe } = shop(world)
    await subscribe()
    expect(await subscriptions.check()).toBe(0)
  })

  it('repeats the end at the provider when that failed', async () => {
    const world = worldFrom()
    const { subscriptions, subscribe, check, last } = shop({ ...world, provider: { ...world.provider, end: async () => { throw new Error('the provider is down') } } })
    const { ref, payment } = await subscribe()
    await expect(subscriptions.handle(world.sendBack(payment, PRICE))).rejects.toThrow('the provider is down')
    expect(last()).toMatchObject({ active: false })
    expect(world.hasEnded(ref)).toBe(false)
    await expect(check()).rejects.toThrow('the provider is down')
    const healthy = shop(world)
    await healthy.check()
    expect(world.hasEnded(ref)).toBe(true)
  })

  it('takes nothing back that was paid when the buyer cancels', async () => {
    const world = worldFrom()
    const { subscriptions, subscribe, last } = shop(world)
    const { ref } = await subscribe()
    const { canceled, subscription } = await subscriptions.cancel({ owner: 'team-1' })
    expect(canceled).toBe(true)
    expect(subscription).toMatchObject({ plan: 'pro', active: true })
    near(subscription!.activeUntil, 30)
    expect(last()).toEqual(subscription)
    expect(await subscriptions.cancel({ owner: 'team-1' })).toEqual({ canceled: false, subscription })

    if (name === 'PayPal') {
      expect(world.hasEnded(ref)).toBe(true)
      expect(await subscriptions.resume('team-1').catch(isUnsupportedOperation)).toBe(true)
      return
    }
    expect(world.hasEnded(ref)).toBe(false)
    near(subscription!.endsAt, 30)
    const resumed = await subscriptions.resume('team-1')
    expect(resumed).toMatchObject({ status: 'active', endsAt: null })
    near(resumed.activeUntil, 33)
    expect((await subscriptions.cancel({ owner: 'team-1' })).canceled).toBe(true)
  })

  it('saves what the app adds together with a cancellation, and only when there is one', async () => {
    const world = worldFrom()
    const { subscriptions, subscribe } = shop(world)
    await db.execute(sql`CREATE TEMP TABLE app_log (entry text)`)
    try {
      const entries = async () => (await db.execute<{ entry: string }>(sql`SELECT entry FROM app_log`)).map(({ entry }) => entry)
      const alsoSave = ({ plan, active }: Subscription) => [sql`INSERT INTO app_log VALUES (${`${plan} ${active}`})`]
      expect(await subscriptions.cancel({ owner: 'team-1', alsoSave })).toEqual({ canceled: false, subscription: null })
      await subscribe()
      await expect(subscriptions.cancel({ owner: 'team-1', alsoSave: () => { throw new Error('the log is full') } })).rejects.toThrow('the log is full')
      await expect(subscriptions.cancel({ owner: 'team-1', now: true, alsoSave: () => { throw new Error('the log is full') } })).rejects.toThrow('the log is full')
      expect(await subscriptions.refresh('team-1')).toMatchObject({ status: 'active', active: true, endsAt: null })
      expect(await entries()).toEqual([])

      await subscriptions.cancel({ owner: 'team-1', alsoSave })
      await subscriptions.cancel({ owner: 'team-1', alsoSave })
      expect(await entries()).toEqual(['pro true'])
      expect((await subscriptions.cancel({ owner: 'team-1', now: true, alsoSave })).canceled).toBe(true)
      expect((await subscriptions.cancel({ owner: 'team-1', now: true, alsoSave })).canceled).toBe(false)
      expect(await entries()).toEqual(['pro true', 'pro true'])
    } finally {
      await db.execute(sql`DROP TABLE app_log`)
    }
  })

  it('cancels later when the provider can not be reached', async () => {
    const world = worldFrom()
    const down = async () => { throw new Error('the provider is down') }
    const { subscriptions, subscribe } = shop({ ...world, provider: { ...world.provider, end: down, ...(world.provider.endLater ? { endLater: down } : {}) } })
    const { ref } = await subscribe()
    await expect(subscriptions.cancel({ owner: 'team-1' })).rejects.toThrow('the provider is down')
    // The days of grace stay as long as a payment can still come.
    near((await subscriptions.get('team-1'))!.activeUntil, 33)
    const healthy = shop(world)
    await healthy.check()
    near(healthy.last()!.activeUntil, 30)
    if (name === 'PayPal') expect(world.hasEnded(ref)).toBe(true)
    else near(healthy.last()!.endsAt, 30)
    expect((await healthy.subscriptions.cancel({ owner: 'team-1' })).canceled).toBe(false)
  })

  it('says what the owner had before, so that one welcome goes out', async () => {
    const world = worldFrom()
    const { subscriptions, subscribe, befores } = shop(world)
    const { ref } = await subscribe()
    expect(befores).toEqual([{ plan: null, active: false }])
    await subscriptions.handle(world.paid(world.pay(ref)))
    expect(befores.at(-1)).toEqual({ plan: 'pro', active: true })
    await subscriptions.cancel({ owner: 'team-1', now: true })
    await subscribe('team-1', 'team')
    expect(befores.at(-1)).toEqual({ plan: 'pro', active: false })
  })

  it('ends at once when that is asked for', async () => {
    const world = worldFrom()
    const { subscriptions, subscribe, last } = shop(world)
    const { ref } = await subscribe()
    expect(await subscriptions.cancel({ owner: 'team-1', now: true })).toMatchObject({ canceled: true, subscription: { active: false } })
    expect(last()).toMatchObject({ active: false })
    expect(world.hasEnded(ref)).toBe(true)
  })

  it('ends the rest of the paid time, too, when it was canceled before', async () => {
    const world = worldFrom()
    const { subscriptions, subscribe } = shop(world)
    await subscribe()
    await subscriptions.cancel({ owner: 'team-1' })
    expect(await subscriptions.cancel({ owner: 'team-1', now: true })).toMatchObject({ canceled: true, subscription: { active: false } })
  })

  it('cancels one that the provider has stopped', async () => {
    const world = worldFrom(daysFromNow(-31))
    const { subscriptions, subscribe } = shop(world)
    const { ref } = await subscribe()
    world.fail(ref)
    world.stop(ref)
    await subscriptions.handle(world.news(ref))
    expect(await subscriptions.get('team-1')).toMatchObject({ status: 'stopped' })
    expect(await subscriptions.cancel({ owner: 'team-1' })).toMatchObject({ canceled: true, subscription: { status: 'ended', active: false } })
    expect(world.hasEnded(ref)).toBe(true)
  })

  it('cancels a page that nobody has used', async () => {
    const world = worldFrom()
    const { subscriptions } = shop(world)
    await subscriptions.start({ owner: 'team-1', plan: 'pro', ...pages })
    expect(await subscriptions.cancel({ owner: 'team-1' })).toEqual({ canceled: false, subscription: null })
    await subscriptions.start({ owner: 'team-1', plan: 'pro', ...pages })
    expect(world.starts).toHaveLength(2)
  })

  it('saves nothing when the app throws, and does it again with the next message', async () => {
    const world = worldFrom()
    let broken = true
    const told: Subscription[] = []
    const { subscriptions, booked } = shop(world, { onChange: (_tx, subscription) => {
      if (broken) throw new Error('no such plan')
      told.push(subscription)
    } })
    const { url } = await subscriptions.start({ owner: 'team-1', plan: 'pro', ...pages })
    const ref = world.agree(url)
    const event = world.paid(world.pay(ref))
    await expect(subscriptions.handle(event)).rejects.toThrow('no such plan')
    expect(await subscriptions.get('team-1')).toBeNull()
    // The money is there, whatever the app says.
    expect(booked()).toEqual([PRICE])
    broken = false
    await subscriptions.handle(event)
    expect(told).toHaveLength(1)
    expect(booked()).toEqual([PRICE])
  })

  it('gives a trial once', async () => {
    const world = worldFrom()
    const { subscriptions, subscribe } = shop(world)
    const trial = { plan: 'pro', trialDays: 14, ...pages }
    const asked = () => {
      const { subscription_data: stripe, startAt } = world.starts.at(-1)! as { subscription_data?: { trial_period_days?: number }; startAt?: string }
      return stripe?.trial_period_days ?? (startAt ? Math.round((Date.parse(startAt) - Date.now()) / DAY) : undefined)
    }
    await subscriptions.start({ owner: 'team-1', ...trial })
    expect(asked()).toBe(14)
    await subscribe('team-2')
    await subscriptions.cancel({ owner: 'team-2', now: true })
    await subscriptions.start({ owner: 'team-2', ...trial })
    expect(asked()).toBeUndefined()
  })

  it('takes over a subscription that the app started itself', async () => {
    const world = worldFrom(daysFromNow(-10))
    const { url } = await world.provider.start({ key: 'account-7', owner: 'team-7', priceRef: world.prices.proOld, seats: 2, ...pages })
    const ref = world.agree(url)
    world.pay(ref)
    const { subscriptions, last, booked, changes } = shop(world)
    expect(await subscriptions.handle(world.news(ref))).toBe(false)

    const adopted = await subscriptions.adopt({ owner: 'team-7', plan: 'pro', providerRef: ref })
    expect(adopted).toMatchObject({ plan: 'pro', seats: 2, active: true })
    near(adopted!.paidUntil, 20)
    // The app has booked that payment long ago.
    expect(booked()).toEqual([])
    expect(await subscriptions.adopt({ owner: 'team-7', plan: 'pro', providerRef: ref })).toEqual(adopted)
    expect(changes).toHaveLength(1)
    await expect(subscriptions.adopt({ owner: 'team-8', plan: 'pro', providerRef: ref })).rejects.toThrow('belongs to team-7')

    await subscriptions.handle(world.paid(world.pay(ref)))
    near(last()!.paidUntil, 50)
    expect(booked()).toEqual([PRICE])
  })

  it('goes on with one whose last payment the app had sent back before', async () => {
    const world = worldFrom(daysFromNow(-10))
    const ref = world.agree((await world.provider.start({ key: 'account-7', owner: 'team-7', priceRef: world.prices.pro, seats: 1, ...pages })).url)
    world.sendBack(world.pay(ref), PRICE)
    const { subscriptions, check, problems, booked } = shop(world)
    expect(await subscriptions.adopt({ owner: 'team-7', plan: 'pro', providerRef: ref })).toMatchObject({ active: true })
    await check()
    expect(world.hasEnded(ref)).toBe(false)
    expect([problems, booked()]).toEqual([[], []])

    // A payment that comes later is one of ours.
    const next = world.pay(ref)
    await subscriptions.handle(world.paid(next))
    await subscriptions.handle(world.sendBack(next, PRICE))
    expect(world.hasEnded(ref)).toBe(true)
  })

  it('ends first at the provider what the buyer still pays for', async () => {
    const world = worldFrom()
    const { subscriptions, subscribe } = shop(world)
    await subscribe('team-1')
    const { ref } = await subscribe('team-2')
    await db.execute(sql`UPDATE billing_subscriptions SET checked_at = now() - interval '3 days'`)
    await db.execute(sql`UPDATE billing_subscriptions SET checked_at = now() - interval '1 hour', end_wanted = 'cut', cut_at = now(), closed_at = now() WHERE owner = 'team-2'`)
    expect(await subscriptions.check({ limit: 1 })).toBe(1)
    expect(world.hasEnded(ref)).toBe(true)
  })

  it('checks what it is given', async () => {
    const { subscriptions } = shop(worldFrom())
    await expect(subscriptions.start({ owner: ' ', plan: 'pro', ...pages })).rejects.toThrow('owner')
    await expect(subscriptions.start({ owner: 'team-1', plan: 'por', ...pages })).rejects.toThrow('there is no plan "por"')
    await expect(subscriptions.start({ owner: 'team-1', plan: 'pro', seats: 0, ...pages })).rejects.toThrow('seats')
    await expect(subscriptions.start({ owner: 'team-1', plan: 'pro', price: 'price_team', ...pages })).rejects.toThrow('no price of the plan')
    expect(await subscriptions.change({ owner: 'team-1', plan: 'team', ...pages }).catch((error: unknown) => isSubscriptionError(error, 'NO_SUBSCRIPTION'))).toBe(true)
    expect(() => shop(worldFrom(), { graceDays: 0 })).toThrow('graceDays')
  })
})

it('changes the plan at Stripe at once, and at PayPal with the next payment', async () => {
  const stripe = stripeWorld()
  const paidNow = shop(stripe)
  await paidNow.subscribe()
  expect(await paidNow.subscriptions.change({ owner: 'team-1', plan: 'team', seats: 5, ...pages })).toMatchObject({ kind: 'changed', subscription: { plan: 'team', seats: 5, nextPlan: null } })
  expect(paidNow.last()).toMatchObject({ plan: 'team', seats: 5 })

  const paypal = paypalWorld()
  const paidLater = shop(paypal)
  const { ref } = await paidLater.subscribe('team-2')
  expect(await paidLater.subscriptions.change({ owner: 'team-2', plan: 'team', seats: 5, ...pages })).toMatchObject({ kind: 'confirm' })
  await paidLater.subscriptions.handle(paypal.news(ref))
  // PayPal takes nothing for the rest of the month, so the plan that is paid stays until then.
  expect(paidLater.last()).toMatchObject({ plan: 'pro', seats: 1, nextPlan: 'team', nextSeats: 5 })
  await paidLater.subscriptions.handle(paypal.paid(paypal.pay(ref)))
  expect(paidLater.last()).toMatchObject({ plan: 'team', seats: 5, nextPlan: null, nextSeats: null })
})

it('keeps exactly what was paid at PayPal when a month becomes a year, or a year a month', async () => {
  const world = paypalWorld()
  const { subscriptions, subscribe, last } = shop(world)
  const { ref } = await subscribe()
  await subscriptions.change({ owner: 'team-1', price: world.prices.year, ...pages })
  await subscriptions.handle(world.news(ref))
  near(last()!.paidUntil, 30)
  near((await subscriptions.cancel({ owner: 'team-1' })).subscription!.activeUntil, 30)

  const { url } = await subscriptions.start({ owner: 'team-2', plan: 'pro', price: world.prices.year, ...pages })
  const yearly = world.agree(url)
  await subscriptions.handle(world.paid(world.pay(yearly)))
  near(last()!.paidUntil, 360)
  await subscriptions.change({ owner: 'team-2', price: world.prices.pro, ...pages })
  await subscriptions.handle(world.news(yearly))
  near((await subscriptions.get('team-2'))!.paidUntil, 360)
  // The next payment is for a month.
  await subscriptions.handle(world.paid(world.pay(yearly)))
  near((await subscriptions.get('team-2'))!.paidUntil, 390)
})

it('finds with the timer that the rest of a canceled time was refunded', async () => {
  const world = paypalWorld()
  const { subscriptions, subscribe, check, last } = shop(world)
  const { payment } = await subscribe()
  await subscriptions.cancel({ owner: 'team-1' })
  expect(last()).toMatchObject({ active: true })
  world.sendBack(payment, PRICE)
  await check()
  expect(last()).toMatchObject({ active: false })
})

it('gives what the owner pays for now, and after it the rest of what was paid before', async () => {
  // Paid at PayPal for 30 days from now, and canceled. Then another plan at Stripe, whose month ends 10 days earlier.
  const paypal = paypalWorld()
  const stripe = stripeWorld(daysFromNow(-10))
  const first = shop(paypal)
  await first.subscribe('team-1', 'pro')
  await first.subscriptions.cancel({ owner: 'team-1' })
  const second = shop(stripe)
  const { payment } = await second.subscribe('team-1', 'team')
  expect(second.last()).toMatchObject({ plan: 'team', active: true, provider: 'stripe' })
  expect(await first.subscriptions.get('team-1')).toEqual(second.last())

  // The end of one is not the end of what the owner has.
  await second.subscriptions.handle(stripe.sendBack(payment, PRICE))
  expect(second.last()).toMatchObject({ plan: 'pro', active: true, provider: 'paypal' })
})

it('keeps a month that was paid a moment before the cancellation', async () => {
  const world = stripeWorld(daysFromNow(-31))
  const { subscriptions, subscribe } = shop(world)
  const { ref } = await subscribe()
  world.fail(ref)
  await subscriptions.handle(world.news(ref))
  expect(await subscriptions.get('team-1')).toMatchObject({ status: 'late' })
  world.pay(ref) // and no message comes
  const { subscription: canceled } = await subscriptions.cancel({ owner: 'team-1' })
  expect(canceled).toMatchObject({ status: 'active', active: true })
  near(canceled!.endsAt, 29)
  expect(world.hasEnded(ref)).toBe(false)
})

it('has days of grace before an end that is months away, and a cancellation comes before that end', async () => {
  const world = stripeWorld(daysFromNow(-31))
  const { subscriptions, subscribe, last } = shop(world)
  const { ref } = await subscribe()
  world.subs.get(ref)!.cancel_at = Math.floor(daysFromNow(90).getTime() / 1000)
  world.fail(ref)
  await subscriptions.handle(world.news(ref))
  expect(last()).toMatchObject({ status: 'late', active: true })
  near(last()!.activeUntil, 2)
  near(last()!.endsAt, 90)
  world.pay(ref)
  const { subscription: canceled } = await subscriptions.cancel({ owner: 'team-1' })
  near(canceled!.endsAt, 29)
  near(canceled!.activeUntil, 29)
})

it('goes on when the only payment of the period went back, and a credit had paid the rest', async () => {
  const world = stripeWorld()
  const { subscriptions, subscribe, problems } = shop(world)
  const { ref } = await subscribe()
  const month = world.invoices[0]!
  month.by_credit = true
  world.invoices.unshift({ ...month, id: 'in_seats', intent: world.pay(ref), billing_reason: 'subscription_update', by_credit: false })
  // The seats are in the same month, so the invoice that the payment made for the next one goes.
  world.invoices.splice(1, 1)
  Object.assign(world.subs.get(ref)!.items.data[0]!, { current_period_start: month.lines.data[0]!.period.start, current_period_end: month.lines.data[0]!.period.end })
  await subscriptions.handle(world.sendBack(world.invoices[0]!.intent, PRICE))
  expect(await subscriptions.get('team-1')).toMatchObject({ status: 'active', active: true })
  expect(world.hasEnded(ref)).toBe(false)
  expect(problems).toEqual([])
})

it('tells somebody about a bank debit that arrives after the cancellation', async () => {
  const world = stripeWorld()
  const { subscriptions, problems, booked } = shop(world)
  const ref = world.agree((await subscriptions.start({ owner: 'team-1', plan: 'pro', ...pages })).url)
  await subscriptions.handle(world.news(ref))
  expect(await subscriptions.cancel({ owner: 'team-1' })).toMatchObject({ canceled: true, subscription: { status: 'ended', active: false } })
  const payment = world.pay(ref)
  world.invoices[0]!.paid_at = Math.floor(Date.now() / 1000) + 60
  await subscriptions.handle(world.paid(payment))
  expect(booked()).toEqual([PRICE])
  expect(problems.map(({ kind, paymentRef }) => [kind, paymentRef])).toEqual([['payment_after_end', payment]])
})

it('closes the page at Stripe when the owner goes to PayPal instead', async () => {
  const stripe = stripeWorld()
  const first = shop(stripe)
  const { url } = await first.subscriptions.start({ owner: 'team-1', plan: 'pro', ...pages })
  await shop(paypalWorld()).subscriptions.start({ owner: 'team-1', plan: 'pro', ...pages })
  expect(await first.check()).toBe(1)
  expect(() => stripe.agree(url)).toThrow('this page is closed')
  // There is nothing more to ask about it.
  expect(await first.check()).toBe(0)
})

it('stops asking for a page that PayPal has forgotten', async () => {
  const world = paypalWorld()
  const { subscriptions, check } = shop(world)
  await subscriptions.start({ owner: 'team-1', plan: 'pro', ...pages })
  world.subs.clear()
  await expect(check()).rejects.toThrow('PAYPAL_SUBSCRIPTION_REQUEST_FAILED')
  await db.execute(sql`UPDATE billing_subscriptions SET created_at = now() - interval '5 days'`)
  await expect(check()).rejects.toThrow('PAYPAL_SUBSCRIPTION_REQUEST_FAILED')
  expect(await check()).toBe(0)
})

it('does not go back when PayPal answers with how it was before the last payment', async () => {
  const world = paypalWorld(daysFromNow(-30))
  const { subscriptions, subscribe, last } = shop(world)
  const { ref, payment } = await subscribe()
  const sub = world.subs.get(ref)!
  const before = { lastPaidAt: sub.lastPaidAt, nextBillingAt: sub.nextBillingAt }
  const renewal = world.pay(ref)
  await subscriptions.handle(world.paid(renewal))
  await subscriptions.handle(world.sendBack(payment, PRICE))
  Object.assign(sub, before)
  await subscriptions.handle(world.news(ref))
  expect(await subscriptions.get('team-1')).toMatchObject({ active: true, paymentRef: renewal })
  near(last()!.paidUntil, 30)
  expect(world.hasEnded(ref)).toBe(false)
})

it('ends one too many when a page is used that was replaced', async () => {
  const world = paypalWorld()
  const { subscriptions, problems, last } = shop(world)
  const old = await subscriptions.start({ owner: 'team-1', plan: 'pro', ...pages })
  const current = await subscriptions.start({ owner: 'team-1', plan: 'team', ...pages })
  // PayPal can't close its page. The first one counts, and the other is ended.
  const first = world.agree(old.url)
  await subscriptions.handle(world.paid(world.pay(first)))
  expect(last()).toMatchObject({ plan: 'pro', active: true })
  const second = world.agree(current.url)
  await subscriptions.handle(world.news(second))
  expect(world.hasEnded(second)).toBe(true)
  expect(world.hasEnded(first)).toBe(false)
  expect(problems.map(({ kind }) => kind)).toEqual(['second_subscription'])
  expect(await subscriptions.get('team-1')).toMatchObject({ plan: 'pro', active: true, providerRef: first })
})

it('does not charge twice for the same days when somebody comes back', async () => {
  const world = paypalWorld()
  const { subscriptions, subscribe } = shop(world)
  await subscribe()
  await subscriptions.cancel({ owner: 'team-1' })
  await subscriptions.start({ owner: 'team-1', plan: 'pro', ...pages })
  near(new Date(world.starts.at(-1)!.startAt as string), 30)
  // Another plan costs something from today on.
  await subscriptions.start({ owner: 'team-1', plan: 'team', ...pages })
  expect(world.starts.at(-1)!.startAt).toBeUndefined()
})

it('says that a refund is missing in the books when only the provider knows of it', async () => {
  const world = paypalWorld()
  const { subscribe, check, problems, booked } = shop(world)
  const { payment } = await subscribe()
  world.sendBack(payment, PRICE)
  await check()
  expect(booked()).toEqual([PRICE])
  expect(problems.map(({ kind, paymentRef }) => [kind, paymentRef])).toEqual([['refund_not_booked', payment]])
})

it('gives each price to one plan', () => {
  expect(() => planPrices({})).toThrow('at least one plan')
  expect(() => planPrices({ pro: 'price_1', team: ['price_2', 'price_1'] })).toThrow('price_1 belongs to "pro" and to "team"')
  const { priceOf, planOf } = planPrices({ pro: ['price_month', 'price_year'] })
  expect([priceOf('pro'), priceOf('pro', 'price_year'), planOf('price_year'), planOf('price_x')]).toEqual(['price_month', 'price_year', 'pro', undefined])
})

it('has the same tables in Drizzle as the installer creates', async () => {
  const [row] = await db.insert(billingSubscriptions).values({ owner: 'team-1', provider: 'stripe', plan: 'pro', priceRef: 'price_pro', seats: 1, status: 'waiting' }).returning()
  expect(row).toMatchObject({ refunds: {}, asked: 0, answered: 0, closedAt: null })
  await expect(db.insert(billingSubscriptions).values({ owner: 'team-1', provider: 'stripe', plan: 'pro', priceRef: 'price_pro', seats: 0, status: 'waiting' })).rejects.toThrow()
})
