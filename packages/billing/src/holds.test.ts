// The same rules against a Stripe and a PayPal that keep their holds.
import type Stripe from 'stripe'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HoldProvider, HoldRef } from './holds.js'
import type { ProviderEvent } from './index.js'
import { paypalHolds } from './paypal/holds.js'
import { classifyStripeEvent } from './stripe.js'
import { stripeHolds } from './holds/stripe.js'

const DAY = 24 * 60 * 60 * 1000
const START = Date.parse('2026-12-01T10:00:00Z')
const request = { chargeKey: 'order-1', amount: 5000n, currency: 'EUR', paypal: { returnUrl: 'https://shop.example/return', cancelUrl: 'https://shop.example/cart' } }

type World = {
  holds: HoldProvider
  /** What the buyer does. */
  approve: () => void
  /** Every request that takes or frees money. */
  moves: () => string[]
  taken: () => number
  /** The provider does the next one of these, and its answer gets lost. */
  loseAnswer: () => void
  /** The time runs out at the provider. */
  runOut: () => void
  /** The event of a capture. */
  event: () => ProviderEvent
}

function stripeWorld(): World {
  type Intent = { id: string; amount: number; currency: string; capture_method: string; metadata: Record<string, string>; client_secret: string; status: string; amount_received: number; latest_charge: unknown }
  const made = new Map<string, { intent: Intent; params: string }>()
  const moves: string[] = []
  let lose = false
  const only = () => [...made.values()][0]!.intent
  const refuse = (type: string, code: string) => { throw Object.assign(new Error(code), { type, code }) }
  const answer = (intent: Intent) => {
    if (lose) { lose = false; throw Object.assign(new Error('connection lost'), { type: 'StripeConnectionError' }) }
    return structuredClone(intent)
  }
  const paymentIntents = {
    create: async (params: Intent, { idempotencyKey }: { idempotencyKey: string }) => {
      const known = made.get(idempotencyKey)
      if (known && known.params !== JSON.stringify(params)) refuse('StripeIdempotencyError', 'idempotency_error')
      if (!known) {
        const intent = { ...params, id: `pi_${made.size + 1}`, client_secret: 'pi_1_secret', status: 'requires_payment_method', amount_received: 0, latest_charge: null }
        made.set(idempotencyKey, { intent, params: JSON.stringify(params) })
      }
      return structuredClone(made.get(idempotencyKey)!.intent)
    },
    retrieve: async (id: string) => structuredClone([...made.values()].find(({ intent }) => intent.id === id)?.intent ?? refuse('StripeInvalidRequestError', 'resource_missing')),
    capture: async (_id: string, { amount_to_capture: amount }: { amount_to_capture: number }) => {
      const intent = only()
      if (intent.status !== 'requires_capture') refuse('StripeInvalidRequestError', 'payment_intent_unexpected_state')
      moves.push(`capture ${amount}`)
      Object.assign(intent, { status: 'succeeded', amount_received: amount })
      return answer(intent)
    },
    cancel: async () => {
      const intent = only()
      if (intent.status === 'succeeded' || intent.status === 'canceled') refuse('StripeInvalidRequestError', 'payment_intent_unexpected_state')
      moves.push('release')
      intent.status = 'canceled'
      return answer(intent)
    },
  }
  const event = () => ({ eventId: 'evt_1', kind: 'other', raw: { id: 'evt_1', type: 'payment_intent.succeeded', data: { object: only() } } }) as ProviderEvent
  return {
    holds: stripeHolds('sk_test', { stripe: { paymentIntents } as unknown as Stripe }),
    approve: () => Object.assign(only(), {
      status: 'requires_capture', latest_charge: { payment_method_details: { type: 'card', card: { capture_before: (Date.now() + 7 * DAY) / 1000 } } },
    }),
    moves: () => moves, taken: () => only().amount_received, loseAnswer: () => { lose = true }, runOut: () => { only().status = 'canceled' }, event,
  }
}

type Json = Record<string, unknown>
type Authorization = { id: string; status: string; create_time: string; expiration_time: string }
type PaypalWorld = World & {
  calls: string[]
  order: () => { status: string; purchase_units: [{ amount: Json; payments: { authorizations: Authorization[]; captures: Json[] } }] }
  renewal: { refuse?: string; listed: boolean; endsHold?: boolean }
  onAuthorize: { refuse?: string; status?: string }
  /** Happens right after the next reading of the order. */
  afterReading: (happens: () => void) => void
  captureStatus: (status: string) => void
}

function paypalWorld(): PaypalWorld {
  type Order = ReturnType<PaypalWorld['order']> & { id: string }
  const [known, moves, calls] = [new Map<string, Json>(), [] as string[], [] as string[]]
  const [renewal, onAuthorize] = [{ listed: true } as PaypalWorld['renewal'], {} as PaypalWorld['onAuthorize']]
  const authorizations = new Map<string, Authorization>()
  let order: Order | undefined
  let lose = false
  let captureStatus = 'COMPLETED'
  let next: (() => void) | undefined
  const approval = { rel: 'payer-action', href: 'https://www.paypal.com/checkoutnow?token=ORDER1' }
  const refusal = (issue: string, links: Json[] = []) => Response.json({ name: 'UNPROCESSABLE_ENTITY', details: [{ issue }], links }, { status: 422 })
  const authorize = (): Authorization => {
    const made = { id: `AUTH${authorizations.size + 1}`, status: onAuthorize.status ?? 'CREATED', create_time: new Date().toISOString(), expiration_time: new Date(START + 29 * DAY).toISOString() }
    authorizations.set(made.id, made)
    return made
  }
  const act = (path: string, body: { amount?: { value: string }; intent?: string; purchase_units?: Json[] }): Response | Json => {
    const [, , , kind, id, action] = path.split('/')
    if (kind === 'orders' && !id) {
      order = { ...body, id: 'ORDER1', status: 'PAYER_ACTION_REQUIRED', links: [approval] } as unknown as Order
      return structuredClone(order) as unknown as Json
    }
    const { payments } = order!.purchase_units[0]
    if (action === 'authorize') {
      if (payments) return refusal('ORDER_ALREADY_AUTHORIZED')
      if (onAuthorize.refuse) return refusal(onAuthorize.refuse, [approval])
      order!.purchase_units[0].payments = { authorizations: [authorize()], captures: [] }
      order!.status = 'COMPLETED'
      return structuredClone(order) as unknown as Json
    }
    const hold = authorizations.get(id!)!
    if (action === 'reauthorize') {
      if (renewal.endsHold) hold.status = 'VOIDED'
      if (renewal.refuse) return refusal(renewal.refuse)
      const renewed = authorize()
      if (renewal.listed) payments.authorizations.push(renewed)
      return { ...renewed }
    }
    if (payments.captures.length > 0) return refusal(action === 'void' ? 'PREVIOUSLY_CAPTURED' : 'AUTHORIZATION_ALREADY_CAPTURED')
    if (hold.status === 'VOIDED') return refusal('AUTHORIZATION_VOIDED')
    if (action === 'void') {
      if (id !== 'AUTH1') return refusal('CANNOT_BE_VOIDED')
      moves.push('release')
      for (const each of authorizations.values()) each.status = 'VOIDED'
      return { ...hold }
    }
    moves.push(`capture ${Math.round(Number(body.amount!.value) * 100)}`)
    const capture = { id: 'CAP1', status: captureStatus, amount: body.amount }
    payments.captures.push(capture)
    hold.status = 'CAPTURED'
    return { ...capture }
  }
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    if (path === '/v1/oauth2/token') return Response.json({ access_token: 'token', expires_in: 3600 })
    if (init?.method !== 'POST') {
      const reading = order ? Response.json(order) : refusal('INVALID_RESOURCE_ID')
      const happens = next
      next = undefined
      happens?.()
      return reading
    }
    calls.push(path)
    const id = new Headers(init.headers).get('paypal-request-id')!
    let answer = known.get(id)
    if (!answer) {
      const result = act(path, JSON.parse(String(init.body)))
      if (result instanceof Response) return result
      answer = result
      known.set(id, answer)
    }
    if (lose && !path.endsWith('/orders') && !path.endsWith('/authorize')) { lose = false; throw new TypeError('fetch failed') }
    return Response.json(answer, { status: 201 })
  }
  return {
    holds: paypalHolds({ clientId: 'id', clientSecret: 'secret', webhookId: 'WH1', fetch: fetcher }) as HoldProvider,
    calls, renewal, onAuthorize, order: () => order!, captureStatus: (status) => { captureStatus = status }, afterReading: (happens) => { next = happens },
    approve: () => { Object.assign(order!, { status: 'APPROVED', links: [] }) },
    moves: () => moves, loseAnswer: () => { lose = true },
    taken: () => (order!.purchase_units[0].payments?.captures ?? []).reduce((sum, capture) => sum + Math.round(Number((capture.amount as { value: string }).value) * 100), 0),
    runOut: () => { for (const each of authorizations.values()) each.status = 'VOIDED' },
    event: () => ({ eventId: 'WH-1', kind: 'other', raw: { event_type: 'PAYMENT.CAPTURE.COMPLETED', resource: { id: 'CAP1', supplementary_data: { related_ids: { order_id: 'ORDER1', authorization_id: 'AUTH1' } } } } }),
  }
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: START }) })
afterEach(() => { vi.useRealTimers() })

const conflict = { code: 'HOLD_CONFLICT', httpStatus: 409 }
const unavailable = (hold: string) => ({ code: 'HOLD_UNAVAILABLE', httpStatus: 409, context: { chargeKey: 'order-1', hold } })

describe.each([['Stripe', stripeWorld], ['PayPal', paypalWorld]] as const)('a hold at %s', (name, open) => {
  const captureRef = name === 'Stripe' ? 'pi_1' : 'CAP1'
  const captured = (amount: bigint) => ({ kind: 'captured', captureRef, amount, currency: 'EUR' })

  async function held() {
    const world = open()
    const { providerRef, clientSecret } = await world.holds.startHold(request)
    const ref: HoldRef = { chargeKey: 'order-1', providerRef, amount: 5000n, currency: 'EUR' }
    expect(await world.holds.checkHold(ref)).toEqual({ kind: 'waiting', clientSecret })
    world.approve()
    expect(await world.holds.checkHold(ref)).toMatchObject({ kind: 'held' })
    return { ...world, ref }
  }

  it('is approved, held and captured in part', async () => {
    const { holds, ref, moves, taken } = await held()
    const hold = await holds.checkHold(ref)
    expect(hold).toEqual({ kind: 'held', ...(name === 'Stripe'
      ? { safeUntil: new Date(START + 7 * DAY), endsAt: new Date(START + 7 * DAY) } : { safeUntil: new Date(START + 3 * DAY), endsAt: new Date(START + 29 * DAY) }) })
    expect(await holds.captureHold(ref, 3000n)).toEqual(captured(3000n))
    expect(await holds.checkHold(ref)).toEqual(captured(3000n))
    expect([moves(), taken()]).toEqual([['capture 3000'], 3000])
  })

  it('is captured once, however often it is asked for, and never with another amount', async () => {
    const { holds, ref, moves } = await held()
    expect(await Promise.all([holds.captureHold(ref, 3000n), holds.captureHold(ref, 3000n), holds.captureHold(ref, 3000n)])).toEqual([captured(3000n), captured(3000n), captured(3000n)])
    expect(await holds.captureHold(ref, 3000n)).toEqual(captured(3000n))
    await expect(holds.captureHold(ref, 2000n)).rejects.toMatchObject({ ...conflict, context: { asked: '2000 EUR', found: '3000 EUR' } })
    expect(moves()).toEqual(['capture 3000'])
  })

  it('takes one of two amounts that are asked for at the same moment', async () => {
    const { holds, ref, moves, taken } = await held()
    const ends = await Promise.allSettled([holds.captureHold(ref, 3000n), holds.captureHold(ref, 2000n)])
    expect(ends.map((end) => end.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(ends.find((end) => end.status === 'rejected')).toMatchObject({ reason: conflict })
    expect([moves().length, ends.find((end) => end.status === 'fulfilled')]).toEqual([1, { status: 'fulfilled', value: captured(BigInt(taken())) }])
  })

  it('returns the first capture when its answer got lost', async () => {
    const { holds, ref, moves, loseAnswer } = await held()
    loseAnswer()
    expect(await holds.captureHold(ref, 3000n)).toEqual(captured(3000n))
    expect(await holds.captureHold(ref, 3000n)).toEqual(captured(3000n))
    expect(moves()).toEqual(['capture 3000'])
  })

  it.each([0n, -1n, 5001n, 3000 as unknown as bigint])('refuses to capture %s of 5000 before it asks the provider', async (amount) => {
    const { holds, ref, moves } = await held()
    await expect(holds.captureHold(ref, amount)).rejects.toMatchObject({ code: 'INVALID_AMOUNT' })
    expect(moves()).toEqual([])
  })

  it('refuses another amount or currency than the hold has', async () => {
    const { holds, ref, moves } = await held()
    for (const other of [{ amount: 9000n }, { currency: 'USD' }]) {
      await expect(holds.captureHold({ ...ref, ...other }, 3000n)).rejects.toMatchObject(conflict)
      await expect(holds.releaseHold({ ...ref, ...other })).rejects.toMatchObject(conflict)
    }
    await expect(holds.captureHold({ ...ref, chargeKey: 'order-2' }, 3000n)).rejects.toThrow('order-2')
    expect(moves()).toEqual([])
  })

  it('is released, and gives no money after that', async () => {
    const { holds, ref, moves, loseAnswer } = await held()
    loseAnswer()
    expect([await holds.releaseHold(ref), await holds.releaseHold(ref), await holds.checkHold(ref)]).toEqual([{ kind: 'released' }, { kind: 'released' }, { kind: 'released' }])
    await expect(holds.captureHold(ref, 3000n)).rejects.toMatchObject(unavailable('released'))
    expect(moves()).toEqual(['release'])
  })

  it('has one winner when it is captured and released at the same moment', async () => {
    const [first, second] = [await held(), await held()]
    const captureFirst = await Promise.all([first.holds.captureHold(first.ref, 3000n), first.holds.releaseHold(first.ref)])
    const releaseFirst = await Promise.all([second.holds.releaseHold(second.ref), second.holds.captureHold(second.ref, 3000n)])
    expect([captureFirst, first.moves()]).toEqual([[captured(3000n), captured(3000n)], ['capture 3000']])
    expect([releaseFirst, second.moves()]).toEqual([[{ kind: 'released' }, { kind: 'released' }], ['release']])
  })

  it('stays captured when it is released later', async () => {
    const { holds, ref, moves } = await held()
    await holds.captureHold(ref, 5000n)
    expect(await holds.releaseHold(ref)).toEqual(captured(5000n))
    expect(moves()).toEqual(['capture 5000'])
  })

  it('is one hold per key, with one amount and currency', async () => {
    const { holds } = open()
    expect(await holds.startHold(request)).toEqual(await holds.startHold(request))
    await expect(holds.startHold({ ...request, amount: 6000n })).rejects.toMatchObject(conflict)
    await expect(holds.startHold({ ...request, currency: 'USD' })).rejects.toMatchObject(conflict)
    // Stripe takes a number, so it has an upper limit. PayPal takes a text, and says itself what is too much.
    const wrong = [0n, -1n, 5000 as unknown as bigint, ...(name === 'Stripe' ? [2n ** 60n] : [])]
    for (const amount of wrong) await expect(open().holds.startHold({ ...request, amount })).rejects.toMatchObject({ code: 'INVALID_AMOUNT' })
  })

  it('is released when its time ran out while nobody looked', async () => {
    const { holds, ref, runOut, moves } = await held()
    runOut()
    expect(await holds.checkHold(ref)).toEqual({ kind: 'released' })
    await expect(holds.captureHold(ref, 3000n)).rejects.toMatchObject(unavailable('released'))
    expect(moves()).toEqual([])
  })

  it('has nothing to capture before the buyer approved it', async () => {
    const { holds, moves } = open()
    const { providerRef } = await holds.startHold(request)
    await expect(holds.captureHold({ ...request, providerRef }, 3000n)).rejects.toMatchObject(unavailable('waiting'))
    expect(moves()).toEqual([])
  })

  it('is found by the event of its capture', async () => {
    const { holds, ref, event } = await held()
    await holds.captureHold(ref, 3000n)
    expect(holds.holdRefOf(event())).toBe(ref.providerRef)
    expect(holds.holdRefOf({ eventId: 'x', kind: 'other', raw: null })).toBeUndefined()
    expect(holds.holdRefOf({ eventId: 'x', kind: 'settlement', chargeKey: 'order-1', providerRef: 'pi_1', amount: 1n, currency: 'EUR' })).toBeUndefined()
  })
})

describe('Stripe holds and payments', () => {
  const event = (over: Record<string, unknown>) => ({ id: 'evt_1', type: 'payment_intent.succeeded', data: { object: { id: 'pi_1', capture_method: 'automatic', amount_received: 3000, currency: 'eur', metadata: { chargeKey: 'order-1' }, ...over } } }) as unknown as Stripe.Event
  const classify = (over: Record<string, unknown>) => classifyStripeEvent(event(over), {} as Stripe)

  it('never takes the capture of a hold for the payment of an order', async () => {
    const hold = await classify({ capture_method: 'manual', metadata: { chargeKey: 'order-1', openprim: 'hold' } })
    expect(hold.kind).toBe('other')
    expect(stripeHolds('sk_test', { stripe: {} as Stripe }).holdRefOf(hold)).toBe('pi_1')
  })

  it.each([[{}], [{ capture_method: 'manual' }], [{ metadata: { chargeKey: 'order-1', openprim: 'hold' } }]])('leaves every other payment as it was: %j', async (over) => {
    expect(await classify(over)).toMatchObject({ kind: 'settlement', chargeKey: 'order-1', amount: 3000n, currency: 'EUR' })
  })

  it.each([
    ['a released hold', { status: 'canceled' }, null, 'other'],
    ['a hold that ran out', { status: 'canceled' }, undefined, 'other'],
    ['the rest of a hold that was captured in part', { status: 'succeeded' }, null, 'other'],
    ['money that was captured', { status: 'succeeded' }, 'txn_1', 'refund'],
    ['a payment without a hold', { status: 'succeeded', capture_method: 'automatic' }, null, 'refund'],
  ])('tells whether a refund is one for the books: %s', async (_name, over, balance_transaction, kind) => {
    const intent = { id: 'pi_1', capture_method: 'manual', currency: 'eur', metadata: { chargeKey: 'order-1', openprim: 'hold' }, ...over }
    const refund = { id: 're_1', status: 'succeeded', amount: 2000, currency: 'eur', payment_intent: 'pi_1', balance_transaction }
    const client = { paymentIntents: { retrieve: async () => intent } } as unknown as Stripe
    expect((await classifyStripeEvent({ id: 'evt_1', type: 'refund.created', data: { object: refund } } as unknown as Stripe.Event, client)).kind).toBe(kind)
  })

  it('names no end when Stripe does not', async () => {
    const intent = { id: 'pi_1', status: 'requires_capture', amount: 5000, currency: 'eur', capture_method: 'manual', metadata: { chargeKey: 'order-1', openprim: 'hold' }, latest_charge: { payment_method_details: { type: 'klarna', klarna: {} } } }
    const holds = stripeHolds('sk_test', { stripe: { paymentIntents: { retrieve: async () => intent } } as unknown as Stripe })
    expect(await holds.checkHold({ chargeKey: 'order-1', providerRef: 'pi_1', amount: 5000n, currency: 'EUR' })).toEqual({ kind: 'held' })
  })

  it('needs the secret key as text', () => {
    expect(() => stripeHolds({ secretKey: 'sk' } as unknown as string)).toThrow('secret key')
  })
})

describe('PayPal holds', () => {
  const ref = { chargeKey: 'order-1', providerRef: 'ORDER1', amount: 5000n, currency: 'EUR' }
  async function held() {
    const world = paypalWorld()
    await world.holds.startHold(request)
    world.approve()
    await world.holds.checkHold(ref)
    return world
  }
  const later = (days: number) => { vi.setSystemTime(START + days * DAY) }

  it('are renewed before a capture when three days are over, under the same providerRef', async () => {
    const { holds, calls, moves } = await held()
    later(3.5)
    expect(await holds.captureHold(ref, 3000n)).toMatchObject({ kind: 'captured', amount: 3000n })
    expect(calls.slice(-2)).toEqual(['/v2/payments/authorizations/AUTH1/reauthorize', '/v2/payments/authorizations/AUTH2/capture'])
    expect(moves()).toEqual(['capture 3000'])
  })

  it('are not renewed within three days', async () => {
    const { holds, calls } = await held()
    later(2.9)
    await holds.captureHold(ref, 3000n)
    expect(calls.at(-1)).toBe('/v2/payments/authorizations/AUTH1/capture')
    expect(calls.some((path) => path.endsWith('/reauthorize'))).toBe(false)
  })

  it('stay held when PayPal refuses the renewal, and the app decides', async () => {
    const { holds, moves, renewal } = await held()
    renewal.refuse = 'REAUTHORIZATION_NOT_SUPPORTED'
    later(4)
    expect(await holds.captureHold(ref, 3000n)).toEqual({ kind: 'held', safeUntil: new Date(START + 3 * DAY), endsAt: new Date(START + 29 * DAY), renewalRefused: 'REAUTHORIZATION_NOT_SUPPORTED' })
    expect(moves()).toEqual([])
    expect(await holds.captureHold(ref, 3000n, { withoutGuarantee: true })).toMatchObject({ kind: 'captured', amount: 3000n })
  })

  it('say released when they end just before the renewal', async () => {
    const { holds, moves, renewal } = await held()
    later(4)
    Object.assign(renewal, { refuse: 'AUTHORIZATION_VOIDED', endsHold: true })
    expect(await holds.captureHold(ref, 3000n)).toEqual({ kind: 'released' })
    expect(moves()).toEqual([])
  })

  it('use the renewed hold again after a lost answer, also when the order does not list it', async () => {
    const { holds, calls, moves, renewal, loseAnswer } = await held()
    renewal.listed = false
    later(4)
    loseAnswer()
    await expect(holds.captureHold(ref, 3000n)).rejects.toThrow('fetch failed')
    expect(await holds.captureHold(ref, 3000n)).toMatchObject({ kind: 'captured', amount: 3000n })
    expect([calls.filter((path) => path.endsWith('/reauthorize')).length, calls.at(-1), moves()]).toEqual([2, '/v2/payments/authorizations/AUTH2/capture', ['capture 3000']])
  })

  it('are released through the first hold after a renewal', async () => {
    const { holds, calls, moves, loseAnswer } = await held()
    later(4)
    loseAnswer()
    await expect(holds.captureHold(ref, 3000n)).rejects.toThrow('fetch failed')
    expect([await holds.releaseHold(ref), calls.at(-1), moves()]).toEqual([{ kind: 'released' }, '/v2/payments/authorizations/AUTH1/void', ['release']])
    await expect(holds.captureHold(ref, 3000n)).rejects.toMatchObject(unavailable('released'))
  })

  it('are captured without a renewal when it is too soon by the clock of PayPal', async () => {
    const { holds, calls, renewal } = await held()
    renewal.refuse = 'REAUTHORIZATION_TOO_SOON'
    later(3)
    expect(await holds.captureHold(ref, 3000n)).toMatchObject({ kind: 'captured', amount: 3000n })
    expect(calls.at(-1)).toBe('/v2/payments/authorizations/AUTH1/capture')
  })

  it('stay held when the renewal is denied', async () => {
    const { holds, calls, onAuthorize } = await held()
    onAuthorize.status = 'DENIED'
    later(4)
    expect(await holds.captureHold(ref, 3000n)).toEqual({ kind: 'held', safeUntil: new Date(START + 3 * DAY), endsAt: new Date(START + 29 * DAY), renewalRefused: 'DENIED' })
    expect(await holds.captureHold(ref, 3000n, { withoutGuarantee: true })).toMatchObject({ kind: 'captured', amount: 3000n })
    expect(calls.at(-1)).toBe('/v2/payments/authorizations/AUTH1/capture')
  })

  it('are over after 29 days, also when PayPal still shows them', async () => {
    const { holds } = await held()
    later(29)
    expect(await holds.checkHold(ref)).toEqual({ kind: 'released' })
    await expect(holds.captureHold(ref, 3000n)).rejects.toMatchObject(unavailable('released'))
  })

  it('wait for the buyer again when the card is declined, and are over when PayPal refuses for good', async () => {
    const world = paypalWorld()
    await world.holds.startHold(request)
    world.approve()
    world.onAuthorize.refuse = 'INSTRUMENT_DECLINED'
    expect(await world.holds.checkHold(ref)).toEqual({ kind: 'waiting', clientSecret: 'https://www.paypal.com/checkoutnow?token=ORDER1' })
    world.onAuthorize.refuse = 'PAYER_CANNOT_PAY'
    expect(await world.holds.checkHold(ref)).toEqual({ kind: 'released' })
    world.onAuthorize.refuse = 'SOMETHING_NEW'
    await expect(world.holds.checkHold(ref)).rejects.toMatchObject({ name: 'PaypalApiError', status: 422 })
  })

  it('are pending while PayPal reviews them, and take nothing', async () => {
    const world = paypalWorld()
    await world.holds.startHold(request)
    world.approve()
    world.onAuthorize.status = 'PENDING'
    expect([await world.holds.checkHold(ref), await world.holds.captureHold(ref, 3000n), world.moves()]).toEqual([{ kind: 'pending' }, { kind: 'pending' }, []])
  })

  it('are pending while PayPal checks a capture, and take no other amount', async () => {
    const { holds, moves, captureStatus, order } = await held()
    captureStatus('PENDING')
    expect([await holds.captureHold(ref, 3000n), await holds.captureHold(ref, 3000n), await holds.checkHold(ref)]).toEqual(Array(3).fill({ kind: 'pending', amount: 3000n }))
    await expect(holds.captureHold(ref, 2000n)).rejects.toMatchObject({ ...conflict, context: { asked: '2000 EUR', found: '3000 EUR' } })
    order().purchase_units[0].payments.captures[0]!.status = 'COMPLETED'
    expect(await holds.captureHold(ref, 3000n)).toMatchObject({ kind: 'captured', amount: 3000n })
    expect(moves()).toEqual(['capture 3000'])
  })

  it('are released when PayPal refuses the capture it was checking', async () => {
    const { holds, captureStatus, order } = await held()
    captureStatus('PENDING')
    await holds.captureHold(ref, 3000n)
    order().purchase_units[0].payments.captures[0]!.status = 'DECLINED'
    expect(await holds.checkHold(ref)).toEqual({ kind: 'released' })
    await expect(holds.captureHold(ref, 3000n)).rejects.toMatchObject(unavailable('released'))
  })

  it('reserve nothing when the buyer approves during a release', async () => {
    const world = paypalWorld()
    await world.holds.startHold(request)
    world.afterReading(world.approve)
    expect((await world.holds.releaseHold(ref)).kind).toBe('waiting')
    expect(world.calls.some((path) => path.endsWith('/authorize'))).toBe(false)
  })

  it('can be released before the buyer approves: nothing is reserved', async () => {
    const world = paypalWorld()
    await world.holds.startHold(request)
    expect((await world.holds.releaseHold(ref)).kind).toBe('waiting')
    world.approve()
    expect(await world.holds.releaseHold(ref)).toEqual({ kind: 'released' })
    expect(await world.holds.checkHold(ref)).toEqual({ kind: 'released' })
  })

  it('are not taken for a payment', async () => {
    const world = paypalWorld()
    await world.holds.startHold(request)
    Object.assign(world.order(), { intent: 'CAPTURE' })
    await expect(world.holds.checkHold(ref)).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    await expect(world.holds.checkHold({ ...ref, providerRef: '../x' })).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
  })

  it.each([
    ['CHECKOUT.ORDER.APPROVED', { id: 'ORDER1', intent: 'AUTHORIZE' }, 'ORDER1'],
    ['CHECKOUT.ORDER.APPROVED', { id: 'ORDER1', intent: 'CAPTURE' }, undefined],
    ['PAYMENT.AUTHORIZATION.VOIDED', { id: 'AUTH1', supplementary_data: { related_ids: { order_id: 'ORDER1' } } }, 'ORDER1'],
    ['PAYMENT.CAPTURE.COMPLETED', { id: 'CAP1', supplementary_data: { related_ids: { order_id: 'ORDER1' } } }, undefined],
    ['BILLING.SUBSCRIPTION.ACTIVATED', { id: 'I-SUB' }, undefined],
  ])('are found by their events: %s', (event_type, resource, found) => {
    expect(paypalWorld().holds.holdRefOf({ eventId: 'WH-1', kind: 'other', raw: { event_type, resource } })).toBe(found)
  })
})
