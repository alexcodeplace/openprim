import { act, render, screen, waitFor } from '@testing-library/react'
import type { Stripe } from '@stripe/stripe-js'
import { useEffect, useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isPaymentConfirmError, isPaymentProviderError } from './errors'
import { PaymentElement } from './PaymentElement'
import { StripePaymentProvider } from './StripePaymentProvider'
import { useConfirmPayment } from './useConfirmPayment'
import { usePaymentElement } from './usePaymentElement'

// A resolved null stub so jsdom never hits the network and Elements accepts the prop.
const stubStripeNull = Promise.resolve(null)

/** Minimal Stripe shape that passes @stripe/react-stripe-js isStripe validation in jsdom. */
// "Nobody paid" takes three seconds, because Stripe is asked twice.
vi.setConfig({ testTimeout: 15_000 })

/** Stripe's answer for a payment that nobody paid yet. */
const OPEN = { paymentIntent: { status: 'requires_payment_method', next_action: null } }

function makeStripeStub(confirmPayment: ReturnType<typeof vi.fn>, retrievePaymentIntent: (secret: string) => Promise<unknown> = async () => OPEN): Stripe {
  const elements = {}
  return {
    elements: vi.fn(() => elements),
    createToken: vi.fn(),
    createPaymentMethod: vi.fn(),
    confirmCardPayment: vi.fn(),
    confirmPayment,
    retrievePaymentIntent,
  } as unknown as Stripe
}

/** Stripe's answer when the buyer pays again for a payment that is no longer open. */
const unexpectedState = (status: string) => ({
  error: { type: 'invalid_request_error', code: 'payment_intent_unexpected_state', message: 'no', payment_intent: { status } },
})

/** The buyer still has to do something: pay a voucher at a shop, or scan a QR code that they closed instead. */
const waitsFor = (type: string) => ({ paymentIntent: { status: 'requires_action', next_action: { type } } })
type Case = [name: string, answer: unknown, expected: unknown]
const waitingFor = (types: string[], expected: unknown) => types.map((type): Case => [`requires_action with ${type}`, waitsFor(type), expected])
const notFinished = { kind: 'error', error: expect.objectContaining({ code: 'payment_not_finished', message: "The payment wasn't finished. Please try again." }) }

function BridgeTestConsumer({
  onReady,
}: {
  onReady: (confirm: ReturnType<typeof useConfirmPayment>['confirm']) => void
}): null {
  const { confirm } = useConfirmPayment()
  const { ready } = usePaymentElement()
  const reported = useRef(false)
  useEffect(() => {
    if (ready && !reported.current) {
      reported.current = true
      onReady(confirm)
    }
  }, [ready, confirm, onReady])
  return null
}

describe('a buyer who comes back from their bank', () => {
  const SECRET = 'pi_1_secret_x'
  afterEach(() => window.history.replaceState(null, '', '/'))

  function ReturnPage() {
    const { status, returned } = useConfirmPayment()
    return <><p role="status">{status}</p><p data-testid="returned">{returned === 'checking' ? returned : (returned?.kind ?? 'nothing')}</p><div data-testid="form"><PaymentElement /></div></>
  }
  async function comeBack(answer: unknown, address = `/return?payment_intent=pi_1&payment_intent_client_secret=${SECRET}`) {
    window.history.replaceState(null, '', address)
    const confirmPayment = vi.fn()
    const retrievePaymentIntent = vi.fn(async () => { if (answer instanceof Error) throw answer; return answer })
    const element = { mount() {}, destroy() {}, on() {}, off() {}, update() {} }
    const stripe = Promise.resolve({ ...makeStripeStub(confirmPayment, retrievePaymentIntent), elements: () => ({ create: () => element, getElement: () => null }) } as unknown as Stripe)
    render(<StripePaymentProvider publishableKey="pk_test_X" clientSecret={SECRET} stripeOverride={stripe}><ReturnPage /></StripePaymentProvider>)
    await act(async () => { await new Promise((done) => setTimeout(done, 20)) })
    return { retrievePaymentIntent, confirmPayment }
  }
  const hasForm = () => screen.getByTestId('form').childElementCount > 0

  it.each([['succeeded', 'succeeded'], ['processing', 'processing'], ['requires_capture', 'processing']])('shows no form when the payment is %s', async (status, kind) => {
    const { retrievePaymentIntent } = await comeBack({ paymentIntent: { status, next_action: null } })
    expect(retrievePaymentIntent).toHaveBeenCalledExactlyOnceWith(SECRET)
    expect(screen.getByRole('status').textContent).toBe(kind)
    expect(screen.getByTestId('returned').textContent).toBe(kind)
    expect(hasForm()).toBe(false)
  })

  it.each([
    ['the bank refused', { paymentIntent: { status: 'requires_payment_method', next_action: null } }],
    ["the buyer left the bank's page early", waitsFor('redirect_to_url')],
    ['Stripe has no answer', { error: { type: 'api_error', message: 'no' } }],
    ['the network is down', new Error('offline')],
  ])('shows the form when %s', async (_name, answer) => {
    await comeBack(answer)
    expect(screen.getByRole('status').textContent).toBe('idle')
    expect(screen.getByTestId('returned').textContent).toBe('nothing')
    expect(hasForm()).toBe(true)
  })

  it('shows no form while Stripe is asked', async () => {
    await comeBack(new Promise(() => {}))
    expect(screen.getByRole('status').textContent).toBe('confirming')
    expect(screen.getByTestId('returned').textContent).toBe('checking')
    expect(hasForm()).toBe(false)
  })

  describe.each([
    ['with the Back button', '/checkout'],
    ['with the address of another payment', '/return?payment_intent=pi_2&payment_intent_client_secret=pi_2_secret_y'],
  ])('%s', (_name, address) => {
    it('shows no form when the payment is on its way', async () => {
      const { retrievePaymentIntent } = await comeBack({ paymentIntent: { status: 'processing', next_action: null } }, address)
      expect(retrievePaymentIntent).toHaveBeenCalledExactlyOnceWith(SECRET)
      expect(screen.getByRole('status').textContent).toBe('processing')
      expect(hasForm()).toBe(false)
    })

    it('shows the form while Stripe is asked', async () => {
      await comeBack(new Promise(() => {}), address)
      expect(screen.getByRole('status').textContent).toBe('idle')
      expect(screen.getByTestId('returned').textContent).toBe('nothing')
      expect(hasForm()).toBe(true)
    })
  })
})

describe('an error without the payment in it', () => {
  const DROPPED = { error: { type: 'api_connection_error', message: 'offline' } }
  async function pay(answer: unknown, now: () => Promise<unknown>) {
    const retrievePaymentIntent = vi.fn<(secret: string) => Promise<unknown>>().mockResolvedValueOnce(OPEN).mockImplementation(now)
    const stripe = Promise.resolve(makeStripeStub(vi.fn(async () => { if (answer instanceof Error) throw answer; return answer }), retrievePaymentIntent))
    let confirmFn: ReturnType<typeof useConfirmPayment>['confirm'] | undefined
    render(
      <StripePaymentProvider publishableKey="pk_test_X" clientSecret="pi_1_secret_x" stripeOverride={stripe}>
        <BridgeTestConsumer onReady={(c) => { confirmFn = c }} />
      </StripePaymentProvider>,
    )
    await waitFor(() => expect(confirmFn).toBeDefined())
    let result: Awaited<ReturnType<ReturnType<typeof useConfirmPayment>['confirm']>> | undefined
    await act(async () => { result = await confirmFn!({ returnUrl: 'https://example.com/return' }) })
    return { result, asked: retrievePaymentIntent.mock.calls.length - 1 }
  }
  const failure = (code: string) => ({ kind: 'error', error: expect.objectContaining({ code }) })

  const processing = async () => ({ paymentIntent: { status: 'processing', next_action: null } })

  it.each<[name: string, now: () => Promise<unknown>, expected: unknown, asked: number]>([
    ['the payment is processing', processing, { kind: 'processing' }, 1],
    ['the payment succeeded', async () => ({ paymentIntent: { status: 'succeeded', next_action: null } }), { kind: 'succeeded' }, 1],
    ['it was still working on the payment', vi.fn(processing).mockResolvedValueOnce(OPEN as never), { kind: 'processing' }, 2],
    ['nobody paid', async () => OPEN, failure('api_connection_error'), 2],
    ['the buyer can still finish it elsewhere', async () => waitsFor('promptpay_display_qr_code'), failure('payment_not_finished'), 2],
    ['it has no answer', async () => DROPPED, failure('payment_unknown'), 1],
    ['the network is down', async () => { throw new Error('offline') }, failure('payment_unknown'), 1],
  ])('asks Stripe, and %s', async (_name, now, expected, asked) => {
    expect(await pay(DROPPED, now)).toEqual({ result: expected, asked })
  })

  it('asks Stripe when Stripe.js itself gives up', async () => {
    expect(await pay(new Error('network'), processing)).toEqual({ result: { kind: 'processing' }, asked: 1 })
  })

  it('does not ask after a mistake in the form, because nothing was sent', async () => {
    const answer = { error: { type: 'validation_error', code: 'incomplete_number', message: 'Your card number is incomplete.' } }
    expect(await pay(answer, async () => DROPPED)).toEqual({ result: failure('incomplete_number'), asked: 0 })
  })
})

describe('StripePaymentProvider', () => {
  function InitializationState() {
    const state = usePaymentElement()
    return <div><span role="status">{state.ready ? 'ready' : 'not ready'}</span>{state.error && <span role="alert">{state.error.message}</span>}</div>
  }
  it('turns SDK initialization rejection into the established visible not-ready error without exposing its diagnostic', async () => {
    const failed = Promise.reject(new Error('private Stripe loader URL'))
    render(<StripePaymentProvider publishableKey="pk_test_X" clientSecret="pi_1_secret_x" stripeOverride={failed}><InitializationState /></StripePaymentProvider>)
    const error = await screen.findByRole('alert')
    expect(error.textContent).toBe('billing-react: Stripe failed to load.')
    expect(error.textContent).not.toContain('private')
    expect(screen.getByRole('status').textContent).toBe('not ready')
  })
  it('ignores a previous pending instance completing null after the current Stripe instance initializes', async () => {
    let resolve!: (value: Stripe | null) => void
    const old = new Promise<Stripe | null>(done => { resolve = done })
    const view = render(<StripePaymentProvider publishableKey="pk_test_X" clientSecret="pi_1_secret_x" stripeOverride={old}><InitializationState /></StripePaymentProvider>)
    const current = Promise.resolve(makeStripeStub(vi.fn()))
    view.rerender(<StripePaymentProvider publishableKey="pk_test_Y" clientSecret="pi_2_secret_y" stripeOverride={current}><InitializationState /></StripePaymentProvider>)
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('ready'))
    await act(async () => { resolve(null); await old })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('status').textContent).toBe('ready')
  })

  it('throws PaymentProviderError synchronously when publishableKey is a secret key', () => {
    let thrown: unknown
    try {
      render(
        <StripePaymentProvider publishableKey="sk_live_X" clientSecret="pi_1_secret_x" stripeOverride={stubStripeNull}>
          <div>child</div>
        </StripePaymentProvider>,
      )
    } catch (e) {
      thrown = e
    }
    expect(isPaymentProviderError(thrown)).toBe(true)
  })

  it('throws PaymentProviderError when clientSecret is malformed', () => {
    let thrown: unknown
    try {
      render(
        <StripePaymentProvider publishableKey="pk_test_X" clientSecret="garbage" stripeOverride={stubStripeNull}>
          <div>child</div>
        </StripePaymentProvider>,
      )
    } catch (e) {
      thrown = e
    }
    expect(isPaymentProviderError(thrown)).toBe(true)
  })

  it('renders children with a valid pk_ + clientSecret (uses stripeOverride, no network)', () => {
    const { getByText } = render(
      <StripePaymentProvider publishableKey="pk_test_X" clientSecret="pi_1_secret_x" stripeOverride={stubStripeNull}>
        <div>child-ok</div>
      </StripePaymentProvider>,
    )
    expect(getByText('child-ok')).toBeTruthy()
  })

  it('does NOT call loadStripe when stripeOverride is supplied (stable memo seam)', async () => {
    // loadStripe is the production path; with an override it must never be invoked.
    const stripeModule = await import('@stripe/stripe-js')
    const spy = vi.spyOn(stripeModule, 'loadStripe')
    render(
      <StripePaymentProvider publishableKey="pk_test_X" clientSecret="pi_1_secret_x" stripeOverride={stubStripeNull}>
        <div>x</div>
      </StripePaymentProvider>,
    )
    expect(spy).not.toHaveBeenCalled()
    spy.mockRestore()
  })

  it('memoizes the Stripe promise across re-renders (Elements group does not remount)', () => {
    let mountCount = 0
    function MountProbe(): null {
      useEffect(() => {
        mountCount++
      }, [])
      return null
    }

    const stripeOverride = Promise.resolve(null)
    const { rerender } = render(
      <StripePaymentProvider publishableKey="pk_test_X" clientSecret="pi_1_secret_x" stripeOverride={stripeOverride}>
        <MountProbe />
      </StripePaymentProvider>,
    )
    expect(mountCount).toBe(1)

    rerender(
      <StripePaymentProvider publishableKey="pk_test_X" clientSecret="pi_1_secret_x" stripeOverride={stripeOverride}>
        <MountProbe />
      </StripePaymentProvider>,
    )
    expect(mountCount).toBe(1)
  })

  it('remounts the Elements group when clientSecret changes (internal key={clientSecret})', () => {
    let mountCount = 0
    function MountProbe(): null {
      useEffect(() => {
        mountCount++
      }, [])
      return null
    }

    const stripeOverride = Promise.resolve(null)
    const { rerender } = render(
      <StripePaymentProvider publishableKey="pk_test_X" clientSecret="pi_1_secret_a" stripeOverride={stripeOverride}>
        <MountProbe />
      </StripePaymentProvider>,
    )
    expect(mountCount).toBe(1)

    rerender(
      <StripePaymentProvider publishableKey="pk_test_X" clientSecret="pi_2_secret_b" stripeOverride={stripeOverride}>
        <MountProbe />
      </StripePaymentProvider>,
    )
    expect(mountCount).toBe(2)
  })

  describe('bridge confirmPayment mapping (real StripePaymentUiBridge)', () => {
    it('calls stripe.confirmPayment with redirect if_required and maps succeeded', async () => {
      const confirmPayment = vi.fn().mockResolvedValue({
        paymentIntent: { status: 'succeeded' },
      })
      const stripeOverride = Promise.resolve(makeStripeStub(confirmPayment))
      let confirmFn: ReturnType<typeof useConfirmPayment>['confirm'] | undefined

      render(
        <StripePaymentProvider
          publishableKey="pk_test_X"
          clientSecret="pi_1_secret_x"
          stripeOverride={stripeOverride}
        >
          <BridgeTestConsumer onReady={(c) => { confirmFn = c }} />
        </StripePaymentProvider>,
      )

      await waitFor(() => expect(confirmFn).toBeDefined())

      let res: Awaited<ReturnType<ReturnType<typeof useConfirmPayment>['confirm']>> | undefined
      await act(async () => {
        res = await confirmFn!({ returnUrl: 'https://example.com/return' })
      })

      expect(confirmPayment).toHaveBeenCalledWith({
        elements: expect.anything(),
        confirmParams: { return_url: 'https://example.com/return' },
        redirect: 'if_required',
      })
      expect(res).toEqual({ kind: 'succeeded' })
    })

    it('maps Stripe error.code verbatim to PaymentConfirmError.code', async () => {
      const confirmPayment = vi.fn().mockResolvedValue({
        error: { code: 'card_declined', message: 'no' },
      })
      const stripeOverride = Promise.resolve(makeStripeStub(confirmPayment))
      let confirmFn: ReturnType<typeof useConfirmPayment>['confirm'] | undefined

      render(
        <StripePaymentProvider
          publishableKey="pk_test_X"
          clientSecret="pi_1_secret_x"
          stripeOverride={stripeOverride}
        >
          <BridgeTestConsumer onReady={(c) => { confirmFn = c }} />
        </StripePaymentProvider>,
      )

      await waitFor(() => expect(confirmFn).toBeDefined())

      let res: Awaited<ReturnType<ReturnType<typeof useConfirmPayment>['confirm']>> | undefined
      await act(async () => {
        res = await confirmFn!({ returnUrl: 'https://example.com/return' })
      })

      expect(res?.kind).toBe('error')
      if (res?.kind === 'error') {
        expect(isPaymentConfirmError(res.error)).toBe(true)
        expect(res.error.code).toBe('card_declined')
        expect(res.error.message).toBe('no')
      }
    })

    it('falls back to error.type when error.code is omitted', async () => {
      const confirmPayment = vi.fn().mockResolvedValue({
        error: { type: 'api_error', message: 'x' },
      })
      const stripeOverride = Promise.resolve(makeStripeStub(confirmPayment))
      let confirmFn: ReturnType<typeof useConfirmPayment>['confirm'] | undefined

      render(
        <StripePaymentProvider
          publishableKey="pk_test_X"
          clientSecret="pi_1_secret_x"
          stripeOverride={stripeOverride}
        >
          <BridgeTestConsumer onReady={(c) => { confirmFn = c }} />
        </StripePaymentProvider>,
      )

      await waitFor(() => expect(confirmFn).toBeDefined())

      let res: Awaited<ReturnType<ReturnType<typeof useConfirmPayment>['confirm']>> | undefined
      await act(async () => {
        res = await confirmFn!({ returnUrl: 'https://example.com/return' })
      })

      expect(res?.kind).toBe('error')
      if (res?.kind === 'error') {
        expect(res.error.code).toBe('api_error')
      }
    })

    it.each<Case>([
      ['processing', { paymentIntent: { status: 'processing' } }, { kind: 'processing' }],
      ['requires_capture', { paymentIntent: { status: 'requires_capture' } }, { kind: 'processing' }],
      ...waitingFor(['boleto_display_details', 'konbini_display_details', 'multibanco_display_details', 'oxxo_display_details', 'display_bank_transfer_instructions', 'verify_with_microdeposits'], { kind: 'processing' }),
      ...waitingFor(['wechat_pay_display_qr_code', 'paynow_display_qr_code', 'promptpay_display_qr_code', 'pix_display_qr_code', 'blik_authorize', 'use_stripe_sdk', 'something_new'], notFinished),
      ['requires_action without a next action', { paymentIntent: { status: 'requires_action', next_action: null } }, notFinished],
      ...['requires_payment_method', 'requires_confirmation', 'canceled'].map((status): Case => [status, { paymentIntent: { status } }, notFinished]),
      ['an error for another card, while an older voucher is open', { error: { type: 'card_error', code: 'incorrect_cvc', message: 'Wrong number.', payment_intent: waitsFor('oxxo_display_details').paymentIntent } }, { kind: 'error', error: expect.objectContaining({ code: 'incorrect_cvc' }) }],
      ['an error, but the payment is processing already', unexpectedState('processing'), { kind: 'processing' }],
      ['an error, but the money is reserved already', unexpectedState('requires_capture'), { kind: 'processing' }],
      ['an error, but the payment succeeded already', unexpectedState('succeeded'), { kind: 'succeeded' }],
    ])('tells what became of the payment when Stripe answers %s', async (_name, answer, expected) => {
      const confirmPayment = vi.fn().mockResolvedValue(answer)
      const stripeOverride = Promise.resolve(makeStripeStub(confirmPayment))
      let confirmFn: ReturnType<typeof useConfirmPayment>['confirm'] | undefined

      render(
        <StripePaymentProvider
          publishableKey="pk_test_X"
          clientSecret="pi_1_secret_x"
          stripeOverride={stripeOverride}
        >
          <BridgeTestConsumer onReady={(c) => { confirmFn = c }} />
        </StripePaymentProvider>,
      )

      await waitFor(() => expect(confirmFn).toBeDefined())

      let res: Awaited<ReturnType<ReturnType<typeof useConfirmPayment>['confirm']>> | undefined
      await act(async () => {
        res = await confirmFn!({ returnUrl: 'https://example.com/return' })
      })

      expect(res).toEqual(expected)
    })

    it('maps neither paymentIntent nor error to requires_redirect (browser redirecting)', async () => {
      const confirmPayment = vi.fn().mockResolvedValue({})
      const stripeOverride = Promise.resolve(makeStripeStub(confirmPayment))
      let confirmFn: ReturnType<typeof useConfirmPayment>['confirm'] | undefined

      render(
        <StripePaymentProvider
          publishableKey="pk_test_X"
          clientSecret="pi_1_secret_x"
          stripeOverride={stripeOverride}
        >
          <BridgeTestConsumer onReady={(c) => { confirmFn = c }} />
        </StripePaymentProvider>,
      )

      await waitFor(() => expect(confirmFn).toBeDefined())

      let res: Awaited<ReturnType<ReturnType<typeof useConfirmPayment>['confirm']>> | undefined
      await act(async () => {
        res = await confirmFn!({ returnUrl: 'https://example.com/return' })
      })

      expect(res).toEqual({ kind: 'requires_redirect' })
    })

    it('falls back to payment_failed sentinel when error.code and error.type are both absent', async () => {
      const confirmPayment = vi.fn().mockResolvedValue({
        error: { message: 'mystery' },
      })
      const stripeOverride = Promise.resolve(makeStripeStub(confirmPayment))
      let confirmFn: ReturnType<typeof useConfirmPayment>['confirm'] | undefined

      render(
        <StripePaymentProvider
          publishableKey="pk_test_X"
          clientSecret="pi_1_secret_x"
          stripeOverride={stripeOverride}
        >
          <BridgeTestConsumer onReady={(c) => { confirmFn = c }} />
        </StripePaymentProvider>,
      )

      await waitFor(() => expect(confirmFn).toBeDefined())

      let res: Awaited<ReturnType<ReturnType<typeof useConfirmPayment>['confirm']>> | undefined
      await act(async () => {
        res = await confirmFn!({ returnUrl: 'https://example.com/return' })
      })

      expect(res?.kind).toBe('error')
      if (res?.kind === 'error') {
        expect(isPaymentConfirmError(res.error)).toBe(true)
        expect(res.error.code).toBe('payment_failed')
        expect(res.error.message).toBe('mystery')
      }
    })
  })
})