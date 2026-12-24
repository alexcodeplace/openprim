import { isD1Client } from '@openprim/db/locking'
import type { D1Client } from '@openprim/db/d1'
import { NotPublicError } from '@openprim/util/public-address'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { bothDatabases } from './d1-harness.js'
import { createWebhooks, webhooksDeliveries, webhooksEndpoints, type Actor, type Webhook, type WebhookEvent, type WebhooksOptions, type WebhooksSchema } from './index.js'
import { signedHeaders } from './signature.js'

const SECRET = 'a secret of the app, only for these tests'
const EVENTS = ['order.paid', 'order.refunded'] as const
type Type = (typeof EVENTS)[number]
const admin = { userId: 'admin', capabilities: ['webhooks.manage'] }
const MINUTE = 60_000
const HOUR = 60 * MINUTE

interface Sent { url: string; headers: Headers; body: string }
const failure = (promise: Promise<unknown>): Promise<unknown> => promise.then(() => 'resolved', (error: unknown) => error)

describe.each(await bothDatabases())('webhooks on %s', (name, h) => {
  const { db } = h
  let clock: Date
  let sent: Sent[]
  let answer: (request: Sent) => Response | Promise<Response>
  const onStopped = vi.fn<(webhook: Webhook) => unknown>()

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = { url: String(input), headers: new Headers(init?.headers), body: String(init?.body) }
    sent.push(request)
    return answer(request)
  }
  const make = (more: Partial<WebhooksOptions<Type>> = {}) =>
    createWebhooks({ db, secret: SECRET, fetch, events: EVENTS, userAgent: 'Example-Webhooks', appWebhooks: true, now: () => clock, onStopped, ...more })
  const hooks = make()
  const later = (ms: number) => { clock = new Date(clock.getTime() + ms) }
  const add = async (path = 'a', events: readonly string[] = ['order.paid']) => (await hooks.add(admin, { name: path, url: `https://hooks.example.com/${path}`, events })).webhook
  const paid = (id: string, data: unknown = {}): WebhookEvent<Type> => ({ id, type: 'order.paid', timestamp: clock, data })
  const log = async (id: string) => (await hooks.deliveries(admin, id)).deliveries
  const ids = () => sent.map(({ headers }) => headers.get('webhook-id'))

  beforeEach(async () => {
    await db.delete(webhooksEndpoints)
    clock = new Date('2026-05-01T10:00:00.000Z')
    sent = []
    answer = () => new Response('ok')
    onStopped.mockReset()
  })
  afterAll(() => h.teardown())

  describe('queueing', () => {
    it('copies an event for every webhook that wants it, is on, and was on before', async () => {
      const both = await add('both', ['order.paid', 'order.refunded'])
      const refunds = await add('refunds', ['order.refunded'])
      const off = await add('off')
      await hooks.switch(admin, off.id, false)
      const earlier = clock
      later(MINUTE)
      const fresh = await add('fresh')
      await hooks.queue([{ ...paid('old'), timestamp: earlier.toISOString() }, paid('new'), { ...paid('back'), type: 'order.refunded' }])
      const events = async ({ id }: Webhook) => (await log(id)).map(({ eventId }) => eventId).reverse()
      expect(await events(both)).toEqual(['old', 'new', 'back'])
      expect(await events(refunds)).toEqual(['back'])
      expect(await events(off)).toEqual([])
      expect(await events(fresh)).toEqual(['new'])
    })

    it('changes nothing when an event comes again', async () => {
      const { id } = await add()
      await hooks.queue([paid('one', { total: 5 })])
      await hooks.deliver()
      await hooks.queue([paid('one', { total: 6 }), paid('one')])
      expect(await log(id)).toMatchObject([{ eventId: 'one', state: 'delivered' }])
      expect(await hooks.deliver()).toEqual({ tried: 0, more: false })
    })

    it('saves an event together with a change of the app, or not at all', async () => {
      const { id } = await add()
      const change = (name: string) => sql`UPDATE webhooks_endpoints SET name = ${name}`
      const run = async (name: string, event: string, breaks: boolean) => {
        const writes = [change(name), ...hooks.queueWrites([paid(event)]), ...(breaks ? [sql`INSERT INTO nowhere VALUES (1)`] : [])]
        if (isD1Client<WebhooksSchema>(db)) {
          const d1 = db as unknown as D1Client<WebhooksSchema>
          const [first, ...others] = writes.map((write) => d1.prepare(write))
          await d1.batch([first!, ...others])
        } else {
          await db.transaction(async (tx) => { for (const write of writes) await tx.execute(write) })
        }
      }
      expect(await failure(run('broken', 'lost', true))).toBeInstanceOf(Error)
      await run('saved', 'kept', false)
      expect(await hooks.list(admin)).toMatchObject([{ name: 'saved' }])
      expect((await log(id)).map(({ eventId }) => eventId)).toEqual(['kept'])
    })

    // Only PostgreSQL has two connections that can meet here.
    it.runIf(name === 'PostgreSQL')('keeps the change of the app when somebody removes a webhook in the same moment', async () => {
      const gone = await add('gone'), stays = await add('stays')
      let removed!: () => void, commit!: () => void
      const isRemoved = new Promise<void>((resolve) => { removed = resolve }), mayCommit = new Promise<void>((resolve) => { commit = resolve })
      const removing = db.transaction(async (tx) => {
        await tx.delete(webhooksEndpoints).where(eq(webhooksEndpoints.id, gone.id))
        removed()
        await mayCommit
      })
      await isRemoved
      const change = failure(db.transaction(async (tx) => {
        await tx.execute(sql`UPDATE webhooks_endpoints SET name = 'changed' WHERE id = ${stays.id}`)
        for (const write of hooks.queueWrites([paid('one')])) await tx.execute(write)
      }))
      try {
        await vi.waitFor(async () => { expect(await db.execute(sql`SELECT 1 FROM pg_locks WHERE NOT granted`)).not.toHaveLength(0) }, { timeout: 30_000 })
      } finally {
        commit()
      }
      await removing
      expect(await change).toBe('resolved')
      expect(await hooks.list(admin)).toMatchObject([{ id: stays.id, name: 'changed' }])
      expect(await log(stays.id)).toMatchObject([{ eventId: 'one', state: 'waiting' }])
    })

    it('refuses what is a mistake in the app', async () => {
      expect(() => hooks.queueWrites([{ ...paid('one'), type: 'order.lost' as Type }])).toThrow(TypeError)
      for (const id of ['', 'a.b', 'a b', 'a\nb', 'x'.repeat(201), undefined as unknown as string]) expect(() => hooks.queueWrites([paid(id)]), id).toThrow(TypeError)
      expect(() => hooks.queueWrites([{ ...paid('one'), timestamp: 'yesterday' }])).toThrow(TypeError)
    })
  })

  describe('delivering', () => {
    it('sends a signed request, and the same body with a new signature when it tries again', async () => {
      const { webhook, secret } = await hooks.add(admin, { name: 'Shop', url: 'https://hooks.example.com/in?key=1', events: ['order.paid'] })
      await hooks.queue([paid('order_1', { total: 12, name: 'é' })])
      const at = clock
      answer = () => new Response('down', { status: 503 })
      expect(await hooks.deliver()).toEqual({ tried: 1, more: false })
      expect(await log(webhook.id)).toMatchObject([
        { event: 'order.paid', state: 'waiting', attempts: 1, status: 503, answer: 'down', createdAt: at, triedAt: at, nextAt: new Date(at.getTime() + 5 * MINUTE) },
      ])
      later(5 * MINUTE)
      answer = () => new Response('thanks')
      await hooks.deliver()
      expect(await log(webhook.id)).toMatchObject([{ state: 'delivered', attempts: 2, status: 200, answer: 'thanks', nextAt: null, triedAt: clock }])

      const [first, second] = sent
      expect(first!.url).toBe('https://hooks.example.com/in?key=1')
      expect(JSON.parse(first!.body)).toEqual({ id: 'order_1', type: 'order.paid', timestamp: at.toISOString(), data: { total: 12, name: 'é' } })
      expect(second!.body).toBe(first!.body)
      expect(Object.fromEntries(first!.headers)).toEqual({
        'content-type': 'application/json', 'user-agent': 'Example-Webhooks', ...await signedHeaders(secret, 'order_1', at, first!.body),
      })
      expect(Object.fromEntries(second!.headers)).toMatchObject(await signedHeaders(secret, 'order_1', clock, first!.body))
      expect(second!.headers.get('webhook-signature')).not.toBe(first!.headers.get('webhook-signature'))
    })

    it('waits longer after every failure, and gives up after eight tries', async () => {
      const { id } = await add()
      await add('other', ['order.refunded'])
      await hooks.queue([paid('one')])
      const start = clock.getTime()
      answer = () => new Response(null, { status: 500 })
      const tries: number[] = []
      for (let next = await hooks.nextDue(); next; next = await hooks.nextDue()) {
        clock = new Date(next.getTime() - 1)
        expect((await hooks.deliver()).tried).toBe(0)
        clock = next
        expect((await hooks.deliver()).tried).toBe(1)
        tries.push((clock.getTime() - start) / MINUTE)
      }
      expect(tries).toEqual([0, 5, 20, 65, 185, 485, 965, 1445])
      expect(await log(id)).toMatchObject([{ state: 'failed', attempts: 8, status: 500, nextAt: null }])
    })

    it('sends the oldest first, one at a time, and lets a webhook rest after a failure', async () => {
      const { id } = await add('down')
      await add('fine')
      await hooks.queue(['one', 'two', 'three'].map((event) => paid(event)))
      const flying = new Set<string>()
      answer = async ({ url }) => {
        expect(flying.has(url)).toBe(false)
        flying.add(url)
        await new Promise((resolve) => { setTimeout(resolve, 5) })
        flying.delete(url)
        return new Response(null, { status: url.endsWith('/down') ? 500 : 200 })
      }
      expect(await hooks.deliver()).toEqual({ tried: 4, more: false })
      expect(sent.filter(({ url }) => url.endsWith('/fine')).map(({ headers }) => headers.get('webhook-id'))).toEqual(['one', 'two', 'three'])
      expect((await log(id)).map(({ attempts }) => attempts)).toEqual([0, 0, 1])
      await hooks.deliver()
      expect((await log(id)).map(({ attempts }) => attempts)).toEqual([0, 1, 1])
    })

    it('serves more webhooks than it asks at once', async () => {
      const many = make({ maxWebhooks: 30 })
      for (let at = 0; at < 15; at++) await many.add(admin, { name: `${at}`, url: `https://hooks.example.com/${at}`, events: ['order.paid'] })
      await many.queue([paid('one'), paid('two')])
      expect(await many.deliver()).toEqual({ tried: 30, more: false })
      expect(new Set(sent.map(({ url, headers }) => url + headers.get('webhook-id'))).size).toBe(30)
    })

    it('never sends a delivery twice when two calls run at the same time', async () => {
      const webhook = await add('a')
      await add('b')
      const flying = new Map<string, number>()
      let most = 0
      answer = async ({ url }) => {
        flying.set(url, (flying.get(url) ?? 0) + 1)
        most = Math.max(most, flying.get(url)!)
        await new Promise((resolve) => { setTimeout(resolve, 3) })
        flying.set(url, flying.get(url)! - 1)
        return new Response('ok')
      }
      const events = Array.from({ length: 12 }, (_, at) => `event-${at}`)
      await hooks.queue(events.map((event) => paid(event)))
      const results = await Promise.all([hooks.deliver(), make().deliver(), hooks.deliver()])
      // A call that finds the webhook busy leaves it to the other one.
      expect(results.reduce((sum, { tried }) => sum + tried, 0)).toBe(24)
      expect(sent).toHaveLength(24)
      expect(new Set(sent.map(({ url, headers }) => url + headers.get('webhook-id'))).size).toBe(24)
      expect(most).toBe(1)
      expect((await log(webhook.id)).every(({ state, attempts }) => state === 'delivered' && attempts === 1)).toBe(true)
    })

    it('tries again after two minutes when a delivery was cut off, and ignores the first one if it comes back', async () => {
      const { id } = await add()
      await hooks.queue([paid('one'), paid('two')])
      let finish!: (response: Response) => void
      let started!: () => void
      const isSent = new Promise<void>((resolve) => { started = resolve })
      answer = () => new Promise((resolve) => { finish = resolve; started() })
      const slow = hooks.deliver({ tries: 1 })
      await isSent
      const end = new Date(clock.getTime() + 2 * MINUTE)
      expect(await log(id)).toMatchObject([{ eventId: 'two', state: 'waiting' }, { eventId: 'one', state: 'sending', nextAt: null }])
      expect(await hooks.nextDue()).toEqual(end)
      clock = new Date(end.getTime() - 1)
      expect(await make().deliver()).toEqual({ tried: 0, more: false })

      clock = end
      answer = () => new Response('second')
      expect(await make().deliver()).toEqual({ tried: 2, more: false })
      finish(new Response('first', { status: 410 }))
      await slow
      expect(await log(id)).toMatchObject([{ eventId: 'two', state: 'delivered' }, { eventId: 'one', state: 'delivered', attempts: 2, answer: 'second' }])
      expect(await hooks.list(admin)).toMatchObject([{ state: 'on', failingSince: null }])
      expect(ids()).toEqual(['one', 'one', 'two'])
    })

    it.runIf(name === 'PostgreSQL')('waits for nobody when it gives back what was cut off', async () => {
      const held = await add('held')
      await add('fine')
      await hooks.queue([paid('one')])
      await db.update(webhooksDeliveries).set({ state: 'sending', attempts: 1, triedAt: clock, nextAt: clock })
      let locked!: () => void, end!: () => void
      const isLocked = new Promise<void>((resolve) => { locked = resolve }), mayEnd = new Promise<void>((resolve) => { end = resolve })
      const holding = db.transaction(async (tx) => {
        await tx.select({ id: webhooksDeliveries.id }).from(webhooksDeliveries).where(eq(webhooksDeliveries.endpointId, held.id)).for('update')
        locked()
        await mayEnd
      })
      await isLocked
      try {
        expect(await hooks.deliver()).toEqual({ tried: 1, more: false })
      } finally {
        end()
      }
      await holding
      expect(await hooks.deliver()).toEqual({ tried: 1, more: false })
      expect(sent.map(({ url }) => url)).toEqual(['https://hooks.example.com/fine', 'https://hooks.example.com/held'])
    })

    it('gives up on a delivery that was cut off in its last try, or whose webhook was switched off', async () => {
      const last = await add('last'), off = await add('off')
      await hooks.queue([paid('one')])
      await db.update(webhooksDeliveries).set({ state: 'sending', attempts: 8, triedAt: clock, nextAt: clock }).where(eq(webhooksDeliveries.endpointId, last.id))
      await db.update(webhooksDeliveries).set({ state: 'sending', attempts: 1, triedAt: clock, nextAt: clock }).where(eq(webhooksDeliveries.endpointId, off.id))
      await hooks.switch(admin, off.id, false)
      expect(await hooks.deliver()).toEqual({ tried: 0, more: false })
      expect([...await log(last.id), ...await log(off.id)]).toMatchObject([{ state: 'failed' }, { state: 'failed' }])
      expect(await hooks.nextDue()).toBeNull()
    })

    it('stops at its limits and says whether there is more', async () => {
      await add()
      await hooks.queue([paid('one'), paid('two'), paid('three')])
      expect(await hooks.deliver({ until: clock })).toEqual({ tried: 0, more: true })
      expect(await hooks.deliver({ tries: 2 })).toEqual({ tried: 2, more: true })
      expect(await hooks.deliver({ tries: 1 })).toEqual({ tried: 1, more: false })
      expect(ids()).toEqual(['one', 'two', 'three'])
    })

    it('takes a redirect and a private address as failures', async () => {
      const { id } = await add()
      await hooks.queue([paid('one')])
      answer = () => new Response(null, { status: 307, headers: { location: 'http://169.254.169.254/' } })
      await hooks.deliver()
      expect(await log(id)).toMatchObject([{ state: 'waiting', status: 307 }])
      later(HOUR)
      answer = () => { throw new NotPublicError('hooks.example.com') }
      await hooks.deliver()
      expect(await log(id)).toMatchObject([{ state: 'waiting', status: null, answer: 'not-public' }])
      // Also when the row was changed by somebody who did not ask this package.
      await db.update(webhooksEndpoints).set({ url: 'https://127.0.0.1/' })
      later(HOUR)
      await hooks.deliver()
      expect(sent.map(({ url }) => url)).toEqual(['https://hooks.example.com/a', 'https://hooks.example.com/a'])
      expect(await log(id)).toMatchObject([{ attempts: 3, answer: 'not-public' }])
    })

    it('goes on with the others when something breaks for one webhook', async () => {
      await add('gone')
      const fine = await add('fine')
      await hooks.queue([paid('one'), paid('two')])
      onStopped.mockRejectedValue(new Error('the mail server is down'))
      answer = ({ url }) => new Response(null, { status: url.endsWith('/gone') ? 410 : 200 })
      expect(await failure(hooks.deliver())).toMatchObject({ message: 'the mail server is down' })
      expect((await log(fine.id)).map(({ state }) => state)).toEqual(['delivered', 'delivered'])
    })
  })

  describe('a server that is gone', () => {
    it('stops at 410, tells the app once, and gives up what waits', async () => {
      const { id } = await add()
      await hooks.queue([paid('one'), paid('two')])
      answer = () => new Response('gone', { status: 410 })
      await hooks.deliver()
      expect(await hooks.list(admin)).toMatchObject([{ id, state: 'stopped', failingSince: clock }])
      expect(await log(id)).toMatchObject([{ eventId: 'two', state: 'failed', attempts: 0 }, { eventId: 'one', state: 'failed', attempts: 1, status: 410 }])
      expect(onStopped.mock.calls).toEqual([[expect.objectContaining({ id, state: 'stopped' })]])

      await hooks.queue([paid('three')])
      expect(await hooks.deliver()).toEqual({ tried: 0, more: false })
      expect(await hooks.nextDue()).toBeNull()
      expect(sent).toHaveLength(1)
      expect(onStopped).toHaveBeenCalledTimes(1)
    })

    it('stops after a day in which nothing arrived', async () => {
      const { id } = await add()
      answer = () => new Response(null, { status: 500 })
      const start = clock
      for (let hour = 0; hour < 24; hour++) {
        await hooks.queue([paid(`event-${hour}`)])
        await hooks.deliver()
        later(HOUR)
      }
      expect(await hooks.list(admin)).toMatchObject([{ state: 'on', failingSince: start }])
      await hooks.deliver()
      expect(await hooks.list(admin)).toMatchObject([{ state: 'stopped', failingSince: start }])
      expect(onStopped).toHaveBeenCalledTimes(1)
      expect((await log(id)).every(({ state }) => state === 'failed')).toBe(true)
    })

    it('counts the day again after a success or with another address', async () => {
      const { id } = await add()
      const failOnce = async (event: string) => {
        answer = () => new Response(null, { status: 500 })
        await hooks.queue([paid(event)])
        await hooks.deliver({ tries: 1 })
      }
      await failOnce('one')
      later(23 * HOUR)
      answer = () => new Response('ok')
      await hooks.deliver()
      expect(await hooks.list(admin)).toMatchObject([{ failingSince: null }])
      later(2 * HOUR)
      await failOnce('two')
      expect(await hooks.list(admin)).toMatchObject([{ state: 'on', failingSince: clock }])
      expect((await hooks.change(admin, id, { name: 'a', url: 'https://hooks.example.com/a', events: ['order.paid'] })).failingSince).toEqual(clock)
      expect((await hooks.change(admin, id, { name: 'a', url: 'https://hooks.example.com/new', events: ['order.paid'] })).failingSince).toBeNull()
      expect(onStopped).not.toHaveBeenCalled()
    })
  })

  describe('management', () => {
    it('needs the right webhooks.manage for every call', async () => {
      const { id } = await add()
      await hooks.queue([paid('one')])
      const [delivery] = await log(id)
      const guest = { userId: 'guest', capabilities: ['orders.manage'] }
      const input = { name: 'x', url: 'https://hooks.example.com/x', events: ['order.paid'] }
      const calls = [
        () => hooks.list(guest), () => hooks.add(guest, input), () => hooks.change(guest, id, input), () => hooks.switch(guest, id, false), () => hooks.renewSecret(guest, id),
        () => hooks.remove(guest, id), () => hooks.deliveries(guest, id), () => hooks.resend(guest, id, delivery!.id), () => hooks.test(guest, id),
      ]
      for (const call of calls) expect(await failure(call()), String(call)).toMatchObject({ code: 'PERMISSION_DENIED', capability: 'webhooks.manage' })
      expect(sent).toEqual([])
      expect(await hooks.list(admin)).toMatchObject([{ id, name: 'a', state: 'on' }])
    })

    it('shows a secret once, and keeps none', async () => {
      const { webhook, secret } = await hooks.add(admin, { name: 'Shop', url: 'https://hooks.example.com/in', events: ['order.paid'] })
      expect(secret).toMatch(/^whsec_[\w+/]{43}=$/)
      await hooks.queue([paid('one')])
      await hooks.deliver()
      const renewed = await hooks.renewSecret(admin, webhook.id)
      expect(renewed.webhook).toEqual(webhook)
      expect(renewed.secret).not.toBe(secret)

      const everything = JSON.stringify([
        await db.select().from(webhooksEndpoints), await db.select().from(webhooksDeliveries), await hooks.list(admin), await hooks.deliveries(admin, webhook.id),
        await hooks.switch(admin, webhook.id, true), await hooks.change(admin, webhook.id, { name: 'Shop', url: 'https://hooks.example.com/in', events: ['order.paid'] }),
        await hooks.test(admin, webhook.id),
      ])
      for (const text of [SECRET, secret, renewed.secret, 'whsec_']) expect(everything).not.toContain(text)
      expect(Object.keys((await hooks.list(admin))[0]!).sort()).toEqual(['createdAt', 'events', 'failingSince', 'id', 'name', 'state', 'tenantId', 'url'])
    })

    it('signs with the new secret as soon as there is one', async () => {
      const { webhook, secret } = await hooks.add(admin, { name: 'Shop', url: 'https://hooks.example.com/in', events: ['order.paid'] })
      await hooks.queue([paid('one'), paid('two')])
      await hooks.deliver({ tries: 1 })
      const renewed = await hooks.renewSecret(admin, webhook.id)
      await hooks.deliver()
      const signature = async (key: string, { headers, body }: Sent) => (await signedHeaders(key, headers.get('webhook-id')!, clock, body))['webhook-signature']
      expect(sent[0]!.headers.get('webhook-signature')).toBe(await signature(secret, sent[0]!))
      expect(sent[1]!.headers.get('webhook-signature')).toBe(await signature(renewed.secret, sent[1]!))
    })

    it('checks what a person types', async () => {
      const good = { name: ' My \n shop ', url: 'https://hooks.example.com/in#part', events: ['order.paid', 'order.refunded', 'order.paid'] }
      const { webhook } = await hooks.add(admin, good)
      expect(webhook).toEqual({ id: webhook.id, tenantId: null, name: 'My shop', url: 'https://hooks.example.com/in', events: ['order.paid', 'order.refunded'], state: 'on', failingSince: null, createdAt: clock })
      expect(await hooks.list(admin)).toEqual([webhook])

      const bad: [string, object][] = [
        ['name', { name: ' ' }], ['name', { name: 'x'.repeat(101) }], ['name', { name: 5 }],
        ['url', { url: 'http://hooks.example.com/' }], ['url', { url: 'https://10.0.0.1/' }], ['url', { url: 'https://localhost/' }], ['url', { url: 'https://hooks.example.com:8443/' }],
        ['url', { url: 'https://user:pw@hooks.example.com/' }], ['url', { url: `https://hooks.example.com/${'x'.repeat(1000)}` }], ['url', { url: undefined }],
        ['events', { events: [] }], ['events', { events: ['order.lost'] }], ['events', { events: ['order.paid', 5] }], ['events', { events: 'order.paid' }],
      ]
      for (const [field, change] of bad) {
        const input = { ...good, ...change } as typeof good
        for (const error of await Promise.all([failure(hooks.add(admin, input)), failure(hooks.change(admin, webhook.id, input))])) {
          expect(error, JSON.stringify(change)).toMatchObject({ name: 'WebhookInputError', field, publicError: { code: 'WEBHOOK_INVALID', status: 422 } })
        }
      }
      expect(await failure(hooks.add(admin, undefined as unknown as typeof good))).toMatchObject({ field: 'name' })
      expect(await hooks.list(admin)).toEqual([webhook])
    })

    it('holds the limit, also when several people add one at the same time', async () => {
      const two = make({ maxWebhooks: 2 })
      const results = await Promise.all(['a', 'b', 'c', 'd'].map((name) => failure(two.add(admin, { name, url: 'https://hooks.example.com/', events: ['order.paid'] }))))
      expect(results.filter((result) => result === 'resolved')).toHaveLength(2)
      for (const error of results.filter((result) => result !== 'resolved')) expect(error).toMatchObject({ name: 'WebhookLimitError', max: 2 })
      expect(await hooks.list(admin)).toHaveLength(2)
    })

    it('gives up what waits when it is switched off, and sends nothing old when it is on again', async () => {
      const { id } = await add()
      await hooks.queue([paid('one')])
      expect(await hooks.switch(admin, id, false)).toMatchObject({ id, state: 'off' })
      expect(await log(id)).toMatchObject([{ eventId: 'one', state: 'failed' }])
      // Saved by a transaction that began before the switch.
      await db.insert(webhooksDeliveries).values({ endpointId: id, eventId: 'late', event: 'order.paid', body: '{}', state: 'waiting', createdAt: clock, nextAt: clock })
      expect(await hooks.nextDue()).toBeNull()
      later(MINUTE)
      expect(await hooks.switch(admin, id, true)).toMatchObject({ id, state: 'on' })
      await hooks.queue([{ ...paid('before'), timestamp: new Date(clock.getTime() - 1) }, paid('after')])
      await hooks.deliver()
      expect(ids()).toEqual(['after'])
    })

    it('leaves a webhook alone that is on already', async () => {
      const { id } = await add()
      await hooks.queue([paid('one')])
      const queuedAt = clock
      later(MINUTE)
      await hooks.switch(admin, id, true)
      await hooks.queue([{ ...paid('two'), timestamp: queuedAt }])
      await hooks.deliver()
      expect(ids()).toEqual(['one', 'two'])
    })

    it('shows what happened, 20 at a time', async () => {
      const { id } = await add(), other = await add('b')
      await hooks.queue(Array.from({ length: 25 }, (_, at) => paid(`event-${at}`)))
      const first = await hooks.deliveries(admin, id)
      expect([first.deliveries.length, first.hasMore, first.deliveries[0]!.eventId]).toEqual([20, true, 'event-24'])
      const second = await hooks.deliveries(admin, id, { before: first.deliveries.at(-1)!.id })
      expect(second.deliveries.map(({ eventId }) => eventId)).toEqual(['event-4', 'event-3', 'event-2', 'event-1', 'event-0'])
      expect(second.hasMore).toBe(false)
      expect(Object.keys(second.deliveries[0]!)).not.toContain('body')
      expect((await hooks.deliveries(admin, other.id)).deliveries).toHaveLength(20)
      for (const before of [Number.NaN, 1.5, '5' as unknown as number]) expect(await failure(hooks.deliveries(admin, id, { before }))).toMatchObject({ field: 'before' })
    })

    it('removes a webhook with everything that it was sent', async () => {
      const { id } = await add()
      await hooks.queue([paid('one')])
      await hooks.remove(admin, id)
      expect(await hooks.list(admin)).toEqual([])
      expect(await db.select().from(webhooksDeliveries)).toEqual([])
      expect(await hooks.deliver()).toEqual({ tried: 0, more: false })
    })

    it('finds nothing under an id that is not there', async () => {
      const mine = await add(), other = await add('b')
      await hooks.queue([paid('one')])
      const [foreign] = await log(other.id)
      const input = { name: 'x', url: 'https://hooks.example.com/x', events: ['order.paid'] }
      for (const id of [crypto.randomUUID(), 'nonsense', '', "' OR 1=1", undefined as unknown as string]) {
        const calls = [
          () => hooks.change(admin, id, input), () => hooks.switch(admin, id, true), () => hooks.renewSecret(admin, id), () => hooks.remove(admin, id),
          () => hooks.deliveries(admin, id), () => hooks.resend(admin, id, 1), () => hooks.test(admin, id),
        ]
        for (const call of calls) expect(await failure(call()), String(call)).toMatchObject({ name: 'WebhookNotFoundError', publicError: { code: 'WEBHOOK_NOT_FOUND', status: 404 } })
      }
      for (const deliveryId of [foreign!.id, 999_999_999, -1, 1.5, Number.NaN, '1' as unknown as number]) {
        expect(await failure(hooks.resend(admin, mine.id, deliveryId)), String(deliveryId)).toMatchObject({ name: 'WebhookNotFoundError' })
      }
      expect(sent).toEqual([])
    })
  })

  describe('customers', () => {
    const acme: Actor = { ...admin, tenantId: 'acme' }, globex: Actor = { ...admin, tenantId: 'globex' }
    const everybody: Actor[] = [acme, globex, admin]
    const input = (name: string) => ({ name, url: `https://hooks.example.com/${name}`, events: ['order.paid'] })
    /** One webhook with one delivery for each. */
    const oneForEach = async () => {
      const own: { actor: Actor; webhook: Webhook; deliveryId: number }[] = []
      for (const actor of everybody) {
        const { webhook } = await hooks.add(actor, input(actor.tenantId ?? 'app'))
        await hooks.queue([{ ...paid('one'), tenantId: actor.tenantId }])
        own.push({ actor, webhook, deliveryId: (await hooks.deliveries(actor, webhook.id)).deliveries[0]!.id })
      }
      return own
    }

    it('sends an event only to the webhooks of the same customer', async () => {
      for (const actor of everybody) expect((await hooks.add(actor, input(actor.tenantId ?? 'app'))).webhook.tenantId).toBe(actor.tenantId ?? null)
      await hooks.queue([
        { ...paid('for-acme'), tenantId: 'acme' }, { ...paid('for-globex'), tenantId: 'globex' }, { ...paid('for-nobody'), tenantId: 'initech' },
        { ...paid('for-the-app'), tenantId: null }, paid('without'),
      ])
      await hooks.deliver()
      expect(sent.map(({ url, headers }) => `${url.split('/').at(-1)} ${headers.get('webhook-id')}`).sort()).toEqual(['acme for-acme', 'app for-the-app', 'app without', 'globex for-globex'])
      // A receiver has no use for it.
      for (const { body } of sent) expect(body).not.toContain('tenant')
    })

    it('finds nothing of anybody else, with every call and in every direction', async () => {
      const own = await oneForEach()
      const before = await db.select().from(webhooksEndpoints).orderBy(webhooksEndpoints.id)
      for (const { actor, webhook } of own) {
        expect(await hooks.list(actor)).toEqual([webhook])
        for (const { webhook: { id }, deliveryId } of own.filter((other) => other.actor !== actor)) {
          const calls = [
            () => hooks.change(actor, id, input('taken')), () => hooks.switch(actor, id, false), () => hooks.switch(actor, id, true), () => hooks.renewSecret(actor, id),
            () => hooks.remove(actor, id), () => hooks.deliveries(actor, id), () => hooks.resend(actor, id, deliveryId), () => hooks.resend(actor, webhook.id, deliveryId),
            () => hooks.test(actor, id),
          ]
          for (const call of calls) expect(await failure(call()), String(call)).toMatchObject({ name: 'WebhookNotFoundError' })
        }
      }
      expect(sent).toEqual([])
      expect(await db.select().from(webhooksEndpoints).orderBy(webhooksEndpoints.id)).toEqual(before)
      expect((await db.select().from(webhooksDeliveries)).map(({ state }) => state)).toEqual(['waiting', 'waiting', 'waiting'])
    })

    it('refuses somebody without a customer, unless the app says that it has webhooks of its own', async () => {
      const own = await oneForEach()
      const { webhook: { id }, deliveryId } = own.find(({ actor }) => actor === admin)!
      const before = await db.select().from(webhooksEndpoints).orderBy(webhooksEndpoints.id)
      const calls = (from: typeof hooks, actor: Actor) => [
        () => from.list(actor), () => from.add(actor, input('new')), () => from.change(actor, id, input('new')), () => from.switch(actor, id, false), () => from.renewSecret(actor, id),
        () => from.remove(actor, id), () => from.deliveries(actor, id), () => from.resend(actor, id, deliveryId), () => from.test(actor, id),
      ]
      const strict = make({ appWebhooks: undefined })
      const forgotten = [admin, { ...admin, tenantId: undefined }, { ...admin, tenantId: null as unknown as undefined }, { ...admin, tenantId: '' }]
      for (const actor of forgotten) for (const call of calls(strict, actor)) {
        expect(await failure(call()), String(call)).toMatchObject({ name: 'WebhookTenantError', publicError: { status: 403 } })
      }
      // An empty ID is a mistake with both.
      for (const call of calls(hooks, { ...admin, tenantId: '' })) expect(await failure(call()), String(call)).toMatchObject({ name: 'WebhookTenantError' })
      expect(sent).toEqual([])
      expect(await db.select().from(webhooksEndpoints).orderBy(webhooksEndpoints.id)).toEqual(before)
      expect(await strict.list(acme)).toHaveLength(1)
    })

    it('lets each of them do everything with their own', async () => {
      const own = await oneForEach()
      for (const { actor, webhook: { id }, deliveryId } of own) {
        const name = `${actor.tenantId ?? 'app'}-new`
        expect(await hooks.change(actor, id, input(name))).toMatchObject({ name, tenantId: actor.tenantId ?? null })
        expect(await hooks.switch(actor, id, false)).toMatchObject({ state: 'off' })
        expect(await hooks.switch(actor, id, true)).toMatchObject({ state: 'on' })
        expect((await hooks.renewSecret(actor, id)).webhook).toMatchObject({ id })
        expect(await hooks.resend(actor, id, deliveryId)).toMatchObject({ ok: true })
        expect(await hooks.test(actor, id)).toMatchObject({ ok: true })
        expect((await hooks.deliveries(actor, id)).deliveries).toHaveLength(2)
      }
      for (const [at, { actor, webhook }] of own.entries()) {
        await hooks.remove(actor, webhook.id)
        expect(await hooks.list(actor)).toEqual([])
        expect(await db.select().from(webhooksEndpoints)).toHaveLength(own.length - at - 1)
      }
    })

    it('counts the limit for each of them', async () => {
      const single = make({ maxWebhooks: 1 })
      for (const actor of everybody) await single.add(actor, input('first'))
      for (const actor of everybody) expect(await failure(single.add(actor, input('second')))).toMatchObject({ name: 'WebhookLimitError', max: 1 })
    })

    it('says whose webhook was stopped', async () => {
      const { webhook } = await hooks.add(acme, input('acme'))
      await hooks.queue([{ ...paid('one'), tenantId: 'acme' }])
      answer = () => new Response(null, { status: 410 })
      await hooks.deliver()
      expect(onStopped.mock.calls).toEqual([[expect.objectContaining({ id: webhook.id, tenantId: 'acme', state: 'stopped' })]])
    })
  })

  describe('sending on request', () => {
    it('sends a delivery again, whatever happened before, and starts with its first try', async () => {
      const { id } = await add()
      await hooks.queue([paid('one')])
      await hooks.deliver()
      const [delivery] = await log(id)
      later(MINUTE)
      expect(await hooks.resend(admin, id, delivery!.id)).toEqual({ ok: true, status: 200, answer: 'ok' })
      expect(sent[1]!.body).toBe(sent[0]!.body)

      answer = () => new Response('no', { status: 500 })
      expect(await hooks.resend(admin, id, delivery!.id)).toEqual({ ok: false, status: 500, answer: 'no' })
      expect(await log(id)).toMatchObject([{ state: 'waiting', attempts: 1, nextAt: new Date(clock.getTime() + 5 * MINUTE) }])

      await hooks.switch(admin, id, false)
      expect(await hooks.resend(admin, id, delivery!.id)).toMatchObject({ ok: false })
      expect(await log(id)).toMatchObject([{ state: 'failed' }])
      expect(await hooks.list(admin)).toMatchObject([{ state: 'off' }])
    })

    it('sends a test event, also to a webhook that is off or wants something else', async () => {
      const { id } = await add('a', ['order.refunded'])
      await hooks.switch(admin, id, false)
      expect(await hooks.test(admin, id)).toEqual({ ok: true, status: 200, answer: 'ok' })
      const [delivery] = await log(id)
      expect(delivery).toMatchObject({ event: 'webhook.test', state: 'delivered', attempts: 1 })
      expect(JSON.parse(sent[0]!.body)).toEqual({ id: delivery!.eventId, type: 'webhook.test', timestamp: clock.toISOString(), data: {} })
      expect(sent[0]!.headers.get('webhook-id')).toBe(delivery!.eventId)
    })

    it('says that another delivery is on its way, and changes nothing', async () => {
      const { id } = await add()
      await hooks.queue([paid('one'), paid('two')])
      let finish!: (response: Response) => void
      let started!: () => void
      const isSent = new Promise<void>((resolve) => { started = resolve })
      answer = () => new Promise((resolve) => { finish = resolve; started() })
      const running = hooks.deliver({ tries: 1 })
      await isSent
      const before = await log(id)
      for (const call of [() => hooks.test(admin, id), ...before.map((delivery) => () => hooks.resend(admin, id, delivery.id))]) {
        expect(await failure(call())).toMatchObject({ name: 'WebhookBusyError', publicError: { code: 'WEBHOOK_BUSY', status: 409 } })
      }
      expect(await log(id)).toEqual(before)
      finish(new Response('ok'))
      await running
      expect(sent).toHaveLength(1)
    })
  })

  it('forgets deliveries that are older than a date', async () => {
    const { id } = await add()
    await hooks.queue([paid('old')])
    later(HOUR)
    await hooks.queue([paid('new')])
    await hooks.forget(clock)
    expect((await log(id)).map(({ eventId }) => eventId)).toEqual(['new'])
  })

  it('refuses options that can not work, and never repeats the secret', () => {
    const bad: Partial<Record<keyof WebhooksOptions<Type>, unknown>>[] = [
      { secret: 'short-secret' }, { secret: undefined }, { fetch: undefined }, { events: [] }, { events: [''] }, { userAgent: '' }, { userAgent: 'a\r\nx: 1' }, { userAgent: 'é' },
      { maxWebhooks: 0 }, { maxWebhooks: 1.5 }, { timeoutMs: 0 }, { timeoutMs: 60_001 }, { timeoutMs: Number.NaN },
    ]
    for (const options of bad) expect(() => make(options as Partial<WebhooksOptions<Type>>), JSON.stringify(options)).toThrow(TypeError)
    expect(() => make({ secret: 'short-secret' })).not.toThrow(/short-secret/)
  })
})
