// The same rules against a Stripe and a PayPal that keep their payment methods and charges.
import type Stripe from 'stripe'
import { pglite } from '@openprim/db/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { IntentStore, PaymentProblem, ProviderEvent } from './index.js'
import { paypalSaved } from './paypal/saved.js'
import { type SavedChargeRef, type SavedProvider, type SaveRef, settleSavedCharge } from './saved.js'
import { billingSchema, dbIntents, pushSchema } from './store-db/index.js'
import { classifyStripeEvent } from './stripe.js'
import { stripeSaved } from './saved/stripe.js'

type Json = Record<string, unknown>
/** What the provider does with the next charge. */
type Mood = 'pays' | 'declines' | 'wants the buyer' | 'needs time' | 'forbids'

type World = {
  saved: SavedProvider
  /** The buyer agrees to save the payment method. */
  agree: () => void
  /** The buyer pays a charge that waits for it. */
  approve: () => void
  /** The buyer tries to pay a charge that waits for it, and the payment is refused. */
  refuse: () => void
  /** The time that a `pending` charge needs is over. */
  finish: () => void
  mood: (mood: Mood) => void
  /** The provider does what the next charge asks for, and its answer gets lost. */
  loseAnswer: () => void
  /** Days later: the provider has forgotten the keys of all requests. */
  forgetKeys: () => void
  /** The buyer removes the payment method at the provider. */
  removeMethod: () => void
  /** The amounts that were taken. */
  taken: string[]
  /** What the provider was told with the last charge. */
  told: () => Json
}

const lost = () => { throw Object.assign(new TypeError('fetch failed'), { type: 'StripeConnectionError' }) }

type StripeWorld = World & {
  /** The payment methods that the last charge can be paid with. */
  types: () => unknown
}

function stripeWorld(method: Json = { type: 'card', card: { brand: 'visa', last4: '4242' } }, attempt: Json | null = null): StripeWorld {
  type Intent = Json & { id: string; status: string; metadata: Json; amount: number; last_payment_error?: Json }
  const known = new Map<string, { asked: string; answer: Json }>()
  const intents = new Map<string, Intent>()
  const methods = new Map<string, Json>([
    ['pm_1', { id: 'pm_1', customer: null, ...method }],
    ['pm_sepa', { id: 'pm_sepa', customer: 'cus_1', type: 'sepa_debit', sepa_debit: { last4: '3000', bank_code: '37040044' } }],
    ['pm_other', { id: 'pm_other', customer: 'cus_other', ...method }],
  ])
  const taken: string[] = []
  let [mood, lose, count, last] = ['pays' as Mood, false, 0, {} as Json]
  const refuse = (type: string, code: string | undefined, message = code) => { throw Object.assign(new Error(message), { type, code }) }
  const once = (make: (params: Json) => Json) => async (params: Json, { idempotencyKey: key }: { idempotencyKey: string }) => {
    const before = known.get(key)
    if (before && before.asked !== JSON.stringify(params)) refuse('StripeIdempotencyError', 'idempotency_error')
    const { answer } = before ?? { answer: make(params) }
    known.set(key, { asked: JSON.stringify(params), answer })
    return structuredClone(answer)
  }
  const intent = (kind: string, status: string) => once((params) => {
    count += 1
    const made = { latest_attempt: attempt, ...params, id: `${kind}_${count}`, client_secret: `${kind}_secret`, status } as unknown as Intent
    intents.set(made.id, made)
    return made
  })
  const retrieve = async (id: string) => structuredClone(intents.get(id) ?? refuse('StripeInvalidRequestError', 'resource_missing'))
  const pay = (charge: Intent) => {
    taken.push(`${charge.amount} ${charge.currency}`)
    Object.assign(charge, { status: 'succeeded', amount_received: charge.amount })
  }
  const charges = () => [...intents.values()].filter((each) => each.id.startsWith('pi_'))
  const startIntent = intent('pi', 'requires_confirmation')
  const stripe = {
    customers: { create: once(() => ({ id: 'cus_1' })) },
    setupIntents: { create: intent('seti', 'requires_payment_method'), retrieve },
    paymentMethods: {
      retrieve: async (id: string) => structuredClone(methods.get(id) ?? refuse('StripeInvalidRequestError', 'resource_missing')),
      detach: async (id: string) => {
        if (!methods.get(id)!.customer) refuse('StripeInvalidRequestError', 'payment_method_not_attached')
        return Object.assign(methods.get(id)!, { customer: null })
      },
    },
    paymentIntents: {
      // The client can be set to a new version of the API. That one takes no list of payment methods any more.
      create: async (params: Json, options: { idempotencyKey: string; apiVersion?: string }) => {
        if (params.payment_method_types && (options.apiVersion ?? '2026-12-16.endive') >= '2026-09-30') {
          refuse('StripeInvalidRequestError', 'payment_method_types_no_longer_supported')
        }
        return startIntent(params, options)
      },
      retrieve,
      // Stripe clears the last error with every update.
      update: async (id: string, { metadata }: { metadata: Json }) => {
        const charge = intents.get(id)!
        return structuredClone(Object.assign(charge, { metadata: { ...charge.metadata, ...metadata }, last_payment_error: undefined }))
      },
      confirm: async (id: string, params: Json) => {
        const charge = intents.get(id)!
        last = params
        if (charge.status !== 'requires_confirmation') refuse('StripeInvalidRequestError', 'payment_intent_unexpected_state')
        const method = methods.get(charge.payment_method as string)
        if (!method?.customer) refuse('StripeInvalidRequestError', 'resource_missing')
        const types = charge.payment_method_types as string[] | undefined
        const automatic = charge.automatic_payment_methods as { allow_redirects?: string } | undefined
        // Stripe takes automatic payment methods, too, when a charge names none.
        if ((automatic || !types) && automatic?.allow_redirects !== 'never' && !params.return_url) {
          refuse('StripeInvalidRequestError', undefined, 'This PaymentIntent is configured to accept payment methods enabled in your Dashboard. Because some of these payment methods might redirect your customer off of your page, you must provide a `return_url`.')
        }
        if (types && !types.includes(method!.type as string)) {
          refuse('StripeInvalidRequestError', undefined, `The PaymentMethod provided (${method!.type}) is not allowed for this PaymentIntent.`)
        }
        const error = mood === 'declines' ? { code: 'card_declined', decline_code: 'insufficient_funds' } : { code: 'authentication_required', decline_code: 'authentication_required' }
        if (mood === 'needs time') charge.status = 'processing'
        else if (mood === 'pays') pay(charge)
        else {
          Object.assign(charge, { status: 'requires_payment_method', payment_method: null, last_payment_error: error })
          refuse('StripeCardError', error.code)
        }
        if (lose) { lose = false; lost() }
        return structuredClone(charge)
      },
    },
  }
  return {
    saved: stripeSaved('sk_test', { stripe: stripe as unknown as Stripe }),
    agree: () => {
      methods.get('pm_1')!.customer = 'cus_1'
      for (const each of intents.values()) if (each.id.startsWith('seti_')) Object.assign(each, { status: 'succeeded', payment_method: 'pm_1' })
    },
    approve: () => charges().forEach(pay), finish: () => charges().forEach(pay), mood: (next) => { mood = next }, loseAnswer: () => { lose = true },
    refuse: () => charges().forEach((charge) => {
      Object.assign(charge, { status: 'requires_payment_method', last_payment_error: { code: 'card_declined', decline_code: 'generic_decline' } })
    }),
    forgetKeys: () => known.clear(), removeMethod: () => { methods.get('pm_1')!.customer = null }, taken, told: () => last,
    types: () => charges().at(-1)?.payment_method_types,
  }
}

type PaypalWorld = World & {
  calls: Array<{ path: string; id: string | null; body: Json }>
  /** Paths that PayPal answers with 403. */
  forbidden: string[]
  setup: Json & { status: string }
  tokens: Map<string, Json>
  /** What PayPal says about every payment it has. */
  captureStatus: (status: string) => void
  loseExchange: () => void
}

function paypalWorld(email = 'jane.doe@example.com'): PaypalWorld {
  type Order = Json & { id: string; status: string; purchase_units: [{ amount: { value: string; currency_code: string }; payments?: { captures: Json[] } }] }
  const known = new Map<string, Json>()
  const orders = new Map<string, Order>()
  const wallet = { paypal: { email_address: email, payer_id: 'PAYER1' } }
  const tokens = new Map<string, Json>([['other-token', { id: 'other-token', customer: { id: 'customer_other' }, payment_source: wallet }]])
  const setup: PaypalWorld['setup'] = {
    id: 'setup-token', status: 'PAYER_ACTION_REQUIRED', customer: { id: 'customer_1' }, payment_source: wallet,
    links: [{ rel: 'approve', href: 'https://www.paypal.com/agreements/approve?approval_session_id=setup-token' }],
  }
  const calls: PaypalWorld['calls'] = []
  const forbidden: string[] = []
  const taken: string[] = []
  let [mood, lose, loseExchange] = ['pays' as Mood, false, false]
  const refusal = (status: number, issue?: string, links: Json[] = []) =>
    Response.json({ name: status === 403 ? 'NOT_AUTHORIZED' : 'UNPROCESSABLE_ENTITY', debug_id: 'debug-1', details: issue ? [{ issue }] : undefined, links }, { status })
  const capture = (order: Order, status: string) => {
    const [unit] = order.purchase_units
    if (status === 'COMPLETED') taken.push(`${Math.round(Number(unit.amount.value) * 100)} ${unit.amount.currency_code.toLowerCase()}`)
    unit.payments = { captures: [{ id: 'CAP1', status, amount: unit.amount }] }
    order.status = 'COMPLETED'
  }
  const act = (path: string, body: Json): Response | Json => {
    if (path === '/v3/vault/setup-tokens') return { ...setup }
    if (path === '/v3/vault/payment-tokens') {
      if (setup.status !== 'APPROVED') return refusal(422, 'INVALID_SETUP_TOKEN')
      setup.status = 'VAULTED'
      tokens.set('token-1', { id: 'token-1', customer: setup.customer, payment_source: wallet })
      return { ...tokens.get('token-1') }
    }
    if (path === '/v2/checkout/orders') {
      const order = { ...body, id: `ORDER${orders.size + 1}`, status: 'CREATED', links: [{ rel: 'approve', href: 'https://www.paypal.com/checkoutnow?token=ORDER1' }] } as unknown as Order
      orders.set(order.id, order)
      return structuredClone(order)
    }
    const order = orders.get(path.split('/')[4]!)!
    const token = (body.payment_source as { paypal?: { vault_id?: string } } | undefined)?.paypal?.vault_id
    if (order.status === 'COMPLETED') return refusal(422, 'ORDER_ALREADY_CAPTURED')
    if (order.status !== 'APPROVED') {
      if (!token) return refusal(422, 'ORDER_NOT_APPROVED')
      if (mood === 'forbids' || !tokens.has(token)) return refusal(403)
      if (mood === 'wants the buyer') return refusal(422, 'PAYER_ACTION_REQUIRED', [{ rel: 'payer-action', href: 'https://www.paypal.com/checkoutnow?token=ORDER1' }])
    }
    if (mood === 'declines') return refusal(422, 'INSTRUMENT_DECLINED', [{ rel: 'redirect', href: 'https://www.paypal.com/checkoutnow?token=ORDER1' }])
    capture(order, mood === 'needs time' ? 'PENDING' : 'COMPLETED')
    return structuredClone(order)
  }
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname: path, searchParams } = new URL(String(input))
    if (path === '/v1/oauth2/token') return Response.json({ access_token: 'token', expires_in: 3600 })
    if (forbidden.some((each) => path.startsWith(each))) return refusal(403)
    const one = path.split('/').at(-1)!
    if (init?.method === 'DELETE') { tokens.delete(one); return new Response(null, { status: 204 }) }
    if (init?.method !== 'POST') {
      if (path === '/v3/vault/payment-tokens') return Response.json({ payment_tokens: [...tokens.values()].filter(({ customer }) => (customer as Json).id === searchParams.get('customer_id')) })
      const found = path.startsWith('/v3/vault/setup') ? (setup.status === 'EXPIRED' ? undefined : setup) : path.startsWith('/v3') ? tokens.get(one) : orders.get(one)
      return found ? Response.json(found) : path.startsWith('/v3') ? refusal(404) : refusal(404, 'INVALID_RESOURCE_ID')
    }
    const [id, body] = [new Headers(init.headers).get('paypal-request-id'), JSON.parse(String(init.body)) as Json]
    calls.push({ path, id, body })
    let answer = known.get(id!)
    if (!answer) {
      const result = act(path, body)
      if (result instanceof Response) return result
      answer = result
      known.set(id!, answer)
    }
    if (lose && path.endsWith('/capture')) { lose = false; lost() }
    if (loseExchange && path === '/v3/vault/payment-tokens') { loseExchange = false; lost() }
    return Response.json(answer, { status: 201 })
  }
  return {
    saved: paypalSaved({ clientId: 'id', clientSecret: 'secret', webhookId: 'WH1', fetch: fetcher }) as SavedProvider,
    agree: () => { setup.status = 'APPROVED' }, approve: () => orders.forEach((order) => { order.status = 'APPROVED' }),
    finish: () => orders.forEach((order) => capture(order, 'COMPLETED')), mood: (next) => { mood = next }, loseAnswer: () => { lose = true },
    refuse: () => { orders.forEach((order) => { order.status = 'APPROVED' }); mood = 'declines' },
    captureStatus: (status) => orders.forEach((order) => order.purchase_units[0].payments?.captures.forEach((each) => { each.status = status })),
    forgetKeys: () => known.clear(), removeMethod: () => { tokens.delete('token-1') }, taken,
    told: () => calls.filter(({ path }) => path.endsWith('/capture')).at(-1)!.body, calls, forbidden, setup, tokens, loseExchange: () => { loseExchange = true },
  }
}

const save = { saveKey: 'save-1', paypal: { returnUrl: 'https://shop.example/return', cancelUrl: 'https://shop.example/account' } }
const request = { chargeKey: 'order-1', amount: 5000n, currency: 'EUR' }

async function withMethod<W extends World>(world: W) {
  const { clientSecret: _, ...started } = await world.saved.startSave(save)
  const saveRef: SaveRef = { saveKey: 'save-1', ...started }
  world.agree()
  const found = await world.saved.checkSave(saveRef)
  if (found.kind !== 'saved') throw new Error(found.kind)
  const { kind: __, ...method } = found
  return { ...world, saveRef, method, order: { ...request, customerRef: method.customerRef, methodRef: method.methodRef } }
}

async function withCharge<W extends World>(open: W) {
  const world = await withMethod(open)
  const ref: SavedChargeRef = { ...request, ...await world.saved.startCharge(world.order) }
  return { ...world, ref }
}

describe.each([['Stripe', stripeWorld], ['PayPal', paypalWorld]] as const)('a saved payment method at %s', (name, open) => {
  const stripe = name === 'Stripe'
  const captured = { kind: 'captured', captureRef: stripe ? 'pi_2' : 'CAP1', amount: 5000n, currency: 'EUR' }

  it('is saved when the buyer agrees', async () => {
    const { saved, agree } = open()
    const { clientSecret, ...started } = await saved.startSave(save)
    const ref = { saveKey: 'save-1', ...started }
    expect(await saved.checkSave(ref)).toEqual({ kind: 'waiting', clientSecret })
    expect(await saved.startSave(save)).toEqual({ ...started, clientSecret })
    agree()
    const method = { kind: 'saved', customerRef: started.customerRef, methodRef: stripe ? 'pm_1' : 'token-1', label: stripe ? 'Visa 4242' : 'PayPal j***@example.com' }
    expect(await saved.checkSave(ref)).toEqual(method)
    expect(await saved.checkSave(ref)).toEqual(method)
    await expect(saved.checkSave({ ...ref, customerRef: 'cus_other' })).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
  })

  it('takes nothing before `charge`, and the money once after it', async () => {
    const { saved, ref, order, taken } = await withCharge(open())
    expect(await saved.checkCharge(ref)).toEqual({ kind: 'started' })
    expect(await saved.startCharge(order)).toEqual({ providerRef: ref.providerRef })
    expect(taken).toEqual([])
    expect(await saved.charge(ref)).toEqual(captured)
    expect(await Promise.all([saved.charge(ref), saved.charge(ref), saved.checkCharge(ref)])).toEqual([captured, captured, captured])
    expect(taken).toEqual(['5000 eur'])
  })

  it('takes it once when it is asked for several times at the same moment', async () => {
    const { saved, ref, taken } = await withCharge(open())
    expect(await Promise.all([saved.charge(ref), saved.charge(ref), saved.charge(ref)])).toEqual([captured, captured, captured])
    expect(taken).toEqual(['5000 eur'])
  })

  it('takes it once when an answer gets lost, also days later', async () => {
    const { saved, ref, taken, loseAnswer, forgetKeys } = await withCharge(open())
    loseAnswer()
    expect(await saved.charge(ref)).toEqual(captured)
    forgetKeys()
    expect(await saved.charge(ref)).toEqual(captured)
    expect(taken).toEqual(['5000 eur'])
  })

  it('tells the provider that the buyer is not there', async () => {
    const { saved, ref, told } = await withCharge(open())
    await saved.charge(ref)
    expect(told()).toEqual(stripe ? { off_session: true }
      : { payment_source: { paypal: { vault_id: 'token-1', stored_credential: { payment_initiator: 'MERCHANT', usage: 'SUBSEQUENT' } } } })
  })

  it('returns a refusal with its reason', async () => {
    const { saved, ref, taken, mood } = await withCharge(open())
    mood('declines')
    expect(await saved.charge(ref)).toEqual({ kind: 'declined', code: stripe ? 'insufficient_funds' : 'INSTRUMENT_DECLINED' })
    expect(await saved.checkCharge(ref)).toMatchObject({ kind: stripe ? 'declined' : 'started' })
    expect(taken).toEqual([])
  })

  it('asks for the buyer when the bank wants that', async () => {
    const { saved, ref, taken, mood, approve } = await withCharge(open())
    mood('wants the buyer')
    expect(await saved.charge(ref)).toEqual({ kind: 'waiting', clientSecret: stripe ? 'pi_secret' : 'https://www.paypal.com/checkoutnow?token=ORDER1' })
    expect(taken).toEqual([])
    approve()
    // The buyer agreed to this charge, also when they have saved another method since.
    expect(await saved.charge({ ...ref, methodRef: 'another' })).toEqual(captured)
    expect(taken).toEqual(['5000 eur'])
  })

  it('still waits for the buyer after their payment was refused', async () => {
    const { saved, ref, taken, mood, approve, refuse } = await withCharge(open())
    mood('wants the buyer')
    const waiting = await saved.charge(ref)
    expect(waiting.kind).toBe('waiting')
    refuse()
    expect(await saved.charge(ref)).toEqual(waiting)
    mood('pays')
    approve()
    expect(await saved.charge(ref)).toEqual(captured)
    expect(taken).toEqual(['5000 eur'])
  })

  it('waits for a payment that needs time', async () => {
    const { saved, ref, taken, mood, finish } = await withCharge(open())
    mood('needs time')
    expect(await saved.charge(ref)).toEqual({ kind: 'pending', amount: 5000n })
    expect(await saved.charge(ref)).toEqual({ kind: 'pending', amount: 5000n })
    finish()
    expect(await saved.charge(ref)).toEqual(captured)
    expect(taken).toEqual(['5000 eur'])
  })

  it('charges nobody else', async () => {
    const { saved, order, taken } = await withMethod(open())
    const others = stripe ? { customerRef: 'cus_other', methodRef: 'pm_other' } : { customerRef: 'customer_other', methodRef: 'other-token' }
    const nobody = { customerRef: undefined as unknown as string, methodRef: 'removed' }
    for (const wrong of [{ methodRef: others.methodRef }, { customerRef: others.customerRef }, { methodRef: '../orders' }, nobody]) {
      await expect(saved.startCharge({ ...order, ...wrong })).rejects.toMatchObject({ code: 'METHOD_GONE', httpStatus: 410 })
    }
    await saved.removeMethod({ customerRef: order.customerRef, methodRef: others.methodRef })
    expect(await saved.startCharge({ ...order, ...others })).toMatchObject({ providerRef: expect.any(String) })
    expect(taken).toEqual([])
  })

  it('is gone after it was removed, however often', async () => {
    const { saved, ref, method, order, taken } = await withCharge(open())
    await Promise.all([saved.removeMethod(method), saved.removeMethod(method)])
    await saved.removeMethod(method)
    await expect(saved.startCharge({ ...order, chargeKey: 'order-2' })).rejects.toMatchObject({ code: 'METHOD_GONE' })
    await expect(saved.charge(ref)).rejects.toMatchObject({ code: 'METHOD_GONE', context: { methodRef: method.methodRef } })
    expect(taken).toEqual([])
  })

  it('refuses the same key with other details', async () => {
    const { saved, ref, order, taken } = await withCharge(open())
    for (const other of [{ amount: 9000n }, { currency: 'USD' }]) {
      await expect(saved.startCharge({ ...order, ...other })).rejects.toMatchObject({ code: 'SAVED_CONFLICT', httpStatus: 409 })
      await expect(saved.charge({ ...ref, ...other })).rejects.toMatchObject({ code: 'SAVED_CONFLICT' })
    }
    await expect(saved.charge({ ...ref, chargeKey: 'order-2' })).rejects.toThrow('order-2')
    await expect(saved.charge({ ...ref, methodRef: 'another' })).rejects.toMatchObject({ code: 'SAVED_CONFLICT', context: { asked: 'another', found: order.methodRef } })
    await expect(saved.startCharge({ ...order, amount: 0n })).rejects.toMatchObject({ code: 'INVALID_AMOUNT' })
    expect(taken).toEqual([])
  })

  describe('charged and booked in one call', () => {
    /** Keeps what the store and the ledger save. After `stopAt` steps, everything that the call asks for fails. */
    function books({ saved: provider }: Pick<World, 'saved'>) {
      const intents = new Map<string, { chargeKey: string; amount: bigint; currency: string; providerRef?: string; settled?: boolean }>()
      const entries = new Map<string, { delta: bigint }>()
      const run = { steps: 0, stopAt: Infinity, after: false }
      const step = <A extends unknown[], T>(act: (...args: A) => Promise<T>) => async (...args: A): Promise<T> => {
        run.steps += 1
        if (run.steps > run.stopAt || (run.steps === run.stopAt && !run.after)) throw new Error('the server stopped')
        const result = await act(...args)
        if (run.steps === run.stopAt) throw new Error('the server stopped')
        return result
      }
      const intentStore: IntentStore = {
        claimIntent: step(async (chargeKey, intent) => {
          const found = intents.get(chargeKey)
          if (!found) intents.set(chargeKey, { chargeKey, ...intent })
          return !found ? 'won' : found.settled ? { ...found, status: 'settled' as const } : 'pending'
        }),
        recordProviderRef: step(async (chargeKey, providerRef) => { intents.get(chargeKey)!.providerRef = providerRef }),
        markIntentSettled: step(async (chargeKey) => { intents.get(chargeKey)!.settled = true }),
        listUnsettledIntents: step(async () => [...intents.values()].filter((intent) => !intent.settled)),
      }
      const ledger = {
        append: step(async (entry: { key: string; delta: bigint }) => {
          const inserted = !entries.has(entry.key)
          if (inserted) entries.set(entry.key, entry)
          return { inserted, id: null }
        }),
      }
      const saved = { ...provider, startCharge: step(provider.startCharge), charge: step(provider.charge) }
      return { run, entries, intents, deps: { saved, intentStore, ledger } }
    }

    it.each([false, true])('once, wherever the server stops (after a step: %s)', async (after) => {
      const total = 9
      for (let stopAt = 1; stopAt <= total; stopAt += 1) {
        const { order, taken, forgetKeys, ...world } = await withMethod(open())
        const { run, entries, deps } = books(world)
        Object.assign(run, { stopAt, after })
        const first = await settleSavedCharge(order, deps).catch(() => 'stopped')
        forgetKeys()
        Object.assign(run, { stopAt: Infinity })
        const again = await settleSavedCharge(order, deps)
        expect([stopAt, first === 'stopped' || stopAt > 8, ['captured', 'settled'].includes(again.kind)]).toEqual([stopAt, true, true])
        expect(await settleSavedCharge(order, deps)).toEqual({ kind: 'settled' })
        expect([stopAt, taken, [...entries.values()].map(({ delta }) => delta)]).toEqual([stopAt, ['5000 eur'], [5000n]])
      }
    })

    it('once for two calls at the same moment', async () => {
      const { order, taken, ...world } = await withMethod(open())
      const { entries, deps } = books(world)
      const ends = await Promise.allSettled([settleSavedCharge(order, deps), settleSavedCharge(order, deps)])
      expect(ends.filter((end) => end.status === 'rejected').every((end) => (end.reason as { code?: string }).code === 'CHARGE_INTENT_PENDING')).toBe(true)
      expect(await settleSavedCharge(order, deps)).toEqual({ kind: 'settled' })
      expect([taken, entries.size]).toEqual([['5000 eur'], 1])
    })

    it('after the time that the payment needs', async () => {
      const { order, taken, mood, finish, ...world } = await withMethod(open())
      const { entries, deps } = books(world)
      mood('needs time')
      expect(await settleSavedCharge(order, deps)).toMatchObject({ kind: 'pending' })
      expect(entries.size).toBe(0)
      finish()
      expect(await settleSavedCharge(order, deps)).toEqual(captured)
      expect([taken, entries.size]).toEqual([['5000 eur'], 1])
    })
  })
})

describe('charged and booked with dbIntents', () => {
  const db = pglite(billingSchema)
  beforeAll(async () => { await pushSchema(db) })
  afterAll(async () => { await db.$client.close() })

  it('takes the money once after a stop, and never counts another amount as paid', async () => {
    const { saved, order, taken } = await withMethod(paypalWorld())
    const entries = new Set<string>()
    const ledger = { append: async ({ key }: { key: string }) => { entries.add(key); return { inserted: true, id: null } } }
    const deps = { saved, ledger, intentStore: dbIntents(db) }
    const more = { ...order, amount: 9000n }
    const conflict = { code: 'SAVED_CONFLICT', context: { asked: '9000 EUR', found: '5000 EUR' } }
    const stopping: SavedProvider = { ...saved, charge: async () => { throw new Error('the server stopped') } }

    await expect(settleSavedCharge(order, { ...deps, saved: stopping })).rejects.toThrow('the server stopped')
    await expect(settleSavedCharge(more, deps)).rejects.toMatchObject(conflict)
    expect(taken).toEqual([])
    expect(await settleSavedCharge(order, deps)).toMatchObject({ kind: 'captured', amount: 5000n })
    expect(await settleSavedCharge(order, deps)).toEqual({ kind: 'settled' })
    await expect(settleSavedCharge(more, deps)).rejects.toMatchObject(conflict)
    expect([taken, entries.size]).toEqual([['5000 eur'], 1])
  })

  const shop = async (chargeKey: string) => {
    const world = await withMethod(paypalWorld())
    const entries = new Set<string>()
    const ledger = { append: async ({ key }: { key: string }) => { entries.add(key); return { inserted: true, id: null } } }
    return { ...world, entries, order: { ...world.order, chargeKey }, deps: { saved: world.saved, ledger, intentStore: dbIntents(db) } }
  }

  it('saves nothing for an amount that the provider can never take', async () => {
    const { order, deps, calls } = await shop('odd-amount')
    const before = calls.length
    await expect(settleSavedCharge({ ...order, amount: 120001n, currency: 'HUF' }, deps)).rejects.toThrow('whole HUF amounts')
    expect(calls).toHaveLength(before)
    expect((await deps.intentStore.listUnsettledIntents(0)).map(({ chargeKey }) => chargeKey)).not.toContain('odd-amount')
  })

  it('takes nothing from another method than the one that was asked for', async () => {
    const { saved, order, deps, taken } = await shop('other-method')
    const stopping: SavedProvider = { ...saved, charge: async () => { throw new Error('the server stopped') } }
    await expect(settleSavedCharge(order, { ...deps, saved: stopping })).rejects.toThrow('the server stopped')
    await expect(settleSavedCharge({ ...order, methodRef: 'token-2' }, deps)).rejects.toMatchObject({ code: 'SAVED_CONFLICT', context: { asked: 'token-2', found: 'token-1' } })
    expect(taken).toEqual([])
  })

  it('takes nothing for a charge that was closed, and books what the buyer paid anyway', async () => {
    const { order, deps, taken, entries, mood, finish } = await shop('closed')
    mood('declines')
    expect(await settleSavedCharge(order, deps)).toEqual({ kind: 'declined', code: 'INSTRUMENT_DECLINED' })
    await deps.intentStore.markIntentFailed('closed')
    mood('pays')
    expect(await settleSavedCharge(order, deps)).toEqual({ kind: 'declined', code: 'closed' })
    expect([taken, entries.size]).toEqual([[], 0])
    finish()
    expect(await settleSavedCharge(order, deps)).toMatchObject({ kind: 'captured', amount: 5000n })
    expect(await settleSavedCharge(order, deps)).toEqual({ kind: 'settled' })
    expect(entries.size).toBe(1)
  })

  it('is over for the app when it closed a charge that waits, and books what the buyer pays at Stripe', async () => {
    const { saved, order: first, mood, approve } = await withMethod(stripeWorld())
    const order = { ...first, chargeKey: 'closed-waiting' }
    const entries = new Set<string>()
    const ledger = { append: async ({ key }: { key: string }) => { entries.add(key); return { inserted: true, id: null } } }
    const deps = { saved, ledger, intentStore: dbIntents(db) }
    mood('wants the buyer')
    expect(await settleSavedCharge(order, deps)).toMatchObject({ kind: 'waiting' })
    await deps.intentStore.markIntentFailed('closed-waiting')
    expect(await settleSavedCharge(order, deps)).toEqual({ kind: 'declined', code: 'closed' })
    approve()
    expect(await settleSavedCharge(order, deps)).toMatchObject({ kind: 'captured', amount: 5000n })
    expect(entries.size).toBe(1)
  })

  it('reports a charge for something that another payment had paid', async () => {
    const { saved, order } = await withMethod(stripeWorld())
    const problems: PaymentProblem[] = []
    const ledger = { append: async () => ({ inserted: false, id: null, existing: { payment: 'stripe:pi_first' } }) }
    const onProblem = (problem: PaymentProblem) => { problems.push(problem) }
    await settleSavedCharge({ ...order, chargeKey: 'second' }, { saved, ledger, intentStore: dbIntents(db), onProblem })
    expect(problems).toMatchObject([{ kind: 'second_payment', chargeKey: 'second', providerRef: 'pi_2', paidBy: 'pi_first' }])
  })

  it('refuses a store that does not say what was paid', async () => {
    const { order, deps, calls } = await shop('only-settled')
    const intentStore = { ...deps.intentStore, claimIntent: async () => 'settled' as never }
    await expect(settleSavedCharge(order, { ...deps, intentStore })).rejects.toThrow('claimIntent has to return what was paid')
    expect(calls.filter(({ path }) => path.startsWith('/v2/checkout'))).toEqual([])
  })

  it('takes nothing for a charge that was closed before it started', async () => {
    const { order, deps, calls } = await shop('closed-early')
    await deps.intentStore.claimIntent('closed-early', { amount: 5000n, currency: 'EUR' })
    await deps.intentStore.markIntentFailed('closed-early')
    expect(await settleSavedCharge(order, deps)).toEqual({ kind: 'declined', code: 'closed' })
    expect(calls.filter(({ path }) => path.startsWith('/v2/checkout'))).toEqual([])
  })

  it('takes the money of the charge that the store has when two calls started one each', async () => {
    const { saved, order, deps, taken, forgetKeys } = await shop('two')
    const startCharge: SavedProvider['startCharge'] = async (asked) => {
      const { providerRef } = await saved.startCharge(asked)
      await deps.intentStore.recordProviderRef('two', providerRef)
      forgetKeys()
      return saved.startCharge(asked)
    }
    expect(await settleSavedCharge(order, { ...deps, saved: { ...saved, startCharge } })).toMatchObject({ kind: 'captured' })
    const kinds = ['ORDER1', 'ORDER2'].map(async (providerRef) => (await saved.checkCharge({ ...request, chargeKey: 'two', providerRef })).kind)
    expect(await Promise.all(kinds)).toEqual(['captured', 'started'])
    expect(taken).toEqual(['5000 eur'])
  })
})

describe('at Stripe', () => {
  it.each([
    ['Visa 4242', { type: 'card', card: { brand: 'visa', last4: '4242', exp_year: 2030, fingerprint: 'abc' }, billing_details: { name: 'Jane Doe', email: 'jane@example.com' } }],
    ['Card 4242', { type: 'card', card: { brand: 'unknown', last4: '4242' } }],
    ['Us bank account 6789', { type: 'us_bank_account', us_bank_account: { last4: '6789', bank_name: 'STRIPE TEST BANK' } }],
    ['Link', { type: 'link', link: { email: 'jane@example.com' } }],
    ['Card', { type: 'card', card: { brand: 'unknown', last4: '4242424242424242' } }],
  ])('the label is %s', async (label, method) => {
    expect((await withMethod(stripeWorld(method))).method.label).toBe(label)
  })

  it('says nothing about other details while another call uses the key', async () => {
    const busy = Object.assign(new Error('another request uses this key'), { type: 'StripeIdempotencyError', code: 'idempotency_key_in_use' })
    const stripe = { setupIntents: { create: async () => { throw busy } } } as unknown as Stripe
    await expect(stripeSaved('sk_test', { stripe }).startSave({ saveKey: 'save-1', customerRef: 'cus_1' })).rejects.toBe(busy)
  })

  const mandate = (type: string) => ({ payment_method_details: { type, [type]: { generated_sepa_debit: 'pm_sepa' } } })
  it.each([
    ['a card', ['card'], undefined, null],
    ['a card from Link', ['card'], { type: 'card', card: { brand: 'visa', last4: '4242', wallet: { type: 'link' } } }, null],
    ['Link', ['link', 'card'], { type: 'link', link: { email: 'jane@example.com' } }, null],
    ['PayPal', ['paypal'], { type: 'paypal', paypal: { payer_email: 'jane@example.com' } }, null],
    ['the mandate of iDEAL', ['sepa_debit'], { type: 'ideal', ideal: {} }, mandate('ideal')],
    ['the mandate of Bancontact', ['sepa_debit'], { type: 'bancontact', bancontact: {} }, mandate('bancontact')],
  ])('charges %s without a page to return to', async (_name, types, method, attempt) => {
    const world = await withCharge(stripeWorld(method, attempt))
    expect(await world.saved.charge(world.ref)).toMatchObject({ kind: 'captured', amount: 5000n })
    expect(world.types()).toEqual(types)
    expect(world.taken).toEqual(['5000 eur'])
  })

  it('charges the SEPA mandate that iDEAL leaves', async () => {
    const attempt = { payment_method_details: { type: 'ideal', ideal: { generated_sepa_debit: 'pm_sepa' } } }
    expect((await withMethod(stripeWorld({ type: 'ideal', ideal: {} }, attempt))).method).toEqual({ customerRef: 'cus_1', methodRef: 'pm_sepa', label: 'Sepa debit 3000' })
  })

  it('reports a charge as a settlement, and names charges and removed methods in other events', async () => {
    const { saved, ref } = await withCharge(stripeWorld())
    const read = (type: string, object: Json) => classifyStripeEvent({ id: 'evt_1', type, data: { object } } as unknown as Stripe.Event, {} as Stripe)
    const intent = { id: ref.providerRef, metadata: { openprim: 'saved', chargeKey: 'order-1' }, amount_received: 5000, currency: 'eur', capture_method: 'automatic' }
    const paid = await read('payment_intent.succeeded', intent)
    expect(paid).toMatchObject({ kind: 'settlement', chargeKey: 'order-1', providerRef: ref.providerRef, amount: 5000n, currency: 'EUR' })
    expect(saved.chargeRefOf(paid)).toBe(ref.providerRef)
    const failed = await read('payment_intent.payment_failed', intent)
    expect([failed.kind, saved.chargeRefOf(failed)]).toEqual(['payment_failed', ref.providerRef])
    expect(saved.chargeRefOf(await read('payment_intent.payment_failed', { ...intent, metadata: {} }))).toBeUndefined()
    expect(saved.chargeRefOf(await read('payment_intent.processing', intent))).toBe(ref.providerRef)
    const gone = await read('payment_method.detached', { id: 'pm_1' })
    expect([saved.removedMethodOf(gone), saved.removedMethodOf(paid), saved.chargeRefOf(gone)]).toEqual(['pm_1', undefined, undefined])
  })
})

describe('at PayPal', () => {
  const event = (event_type: string, resource: Json): ProviderEvent => ({ eventId: 'WH-1', kind: 'other', raw: { event_type, resource } })

  it.each([
    ['jane.doe@example.com', 'PayPal j***@example.com'], ['jd@example.com', 'PayPal ***@example.com'], ['j@example.com', 'PayPal ***@example.com'], ['no address', 'PayPal'],
  ])('the label of %s is %s', async (email, label) => {
    expect((await withMethod(paypalWorld(email))).method.label).toBe(label)
  })

  it('says when the account may not save payment methods', async () => {
    const world = paypalWorld()
    world.forbidden.push('/v3/vault')
    await expect(world.saved.startSave(save)).rejects.toMatchObject({ code: 'SAVING_NOT_ALLOWED', httpStatus: 503, context: { issues: ['NOT_AUTHORIZED'], debugId: 'debug-1' } })
  })

  it('tells an account without permission from a method that is gone, though PayPal answers 403 for both', async () => {
    const allowed = await withCharge(paypalWorld())
    allowed.mood('forbids')
    await expect(allowed.saved.charge(allowed.ref)).rejects.toMatchObject({ code: 'SAVING_NOT_ALLOWED' })
    const removed = await withCharge(paypalWorld())
    removed.removeMethod()
    await expect(removed.saved.charge(removed.ref)).rejects.toMatchObject({ code: 'METHOD_GONE' })
  })

  it('finds a method whose answer got lost, with the key and hours later', async () => {
    for (const later of [false, true]) {
      const world = paypalWorld()
      const { clientSecret: _, ...started } = await world.saved.startSave(save)
      world.agree()
      world.loseExchange()
      await expect(world.saved.checkSave({ saveKey: 'save-1', ...started })).rejects.toThrow('fetch failed')
      if (later) world.forgetKeys()
      const ref = { saveKey: 'save-1', ...started }
      if (!later) {
        // The method is there by now, and another lost answer doesn't make it a failure.
        world.loseExchange()
        await expect(world.saved.checkSave(ref)).rejects.toThrow('fetch failed')
      }
      expect(await world.saved.checkSave(ref)).toMatchObject({ kind: 'saved', methodRef: 'token-1' })
      expect(world.tokens.size).toBe(2)
    }
  })

  it.each([['UNDER_REVIEW', 'pending'], ['DECLINED', 'declined'], ['DENIED', 'declined'], ['REFUNDED', 'captured']])('a payment that is %s is %s', async (status, kind) => {
    const { saved, ref, mood, captureStatus } = await withCharge(paypalWorld())
    mood('needs time')
    await saved.charge(ref)
    captureStatus(status)
    expect((await saved.checkCharge(ref)).kind).toBe(kind)
  })

  it('failed to save when the buyer never came back', async () => {
    const world = paypalWorld()
    const { clientSecret: _, ...started } = await world.saved.startSave(save)
    world.setup.status = 'EXPIRED'
    expect(await world.saved.checkSave({ saveKey: 'save-1', ...started })).toEqual({ kind: 'failed' })
  })

  it('names charges and removed methods in events', async () => {
    const { saved } = paypalWorld()
    expect(saved.chargeRefOf(event('CHECKOUT.ORDER.APPROVED', { id: 'ORDER1' }))).toBe('ORDER1')
    expect(saved.chargeRefOf(event('PAYMENT.CAPTURE.COMPLETED', { id: 'CAP1', supplementary_data: { related_ids: { order_id: 'ORDER1' } } }))).toBe('ORDER1')
    const gone = event('VAULT.PAYMENT-TOKEN.DELETED', { id: 'token-1' })
    expect([saved.removedMethodOf(gone), saved.chargeRefOf(gone), saved.removedMethodOf(event('CHECKOUT.ORDER.APPROVED', { id: 'ORDER1' }))]).toEqual(['token-1', undefined, undefined])
  })
})
