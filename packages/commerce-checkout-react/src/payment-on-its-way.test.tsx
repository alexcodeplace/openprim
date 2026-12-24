import { PaymentElement, StripePaymentProvider, usePaymentElement } from '@openprim/billing-react'
import { act, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CheckoutProvider } from './CheckoutProvider.js'
import type { CheckoutClient, CheckoutStatus } from './client.js'
import { OrderNotChargeableError } from '@openprim/commerce-checkout'
import { CheckoutWireError, OrderIdempotencyConflictError } from './errors.js'
import { clearRecord, loadRecord } from './idempotency.js'
import { useCheckout } from './useCheckout.js'
import { useCheckoutConfirm } from './useCheckoutConfirm.js'

const SECRET = 'pi_1_secret_x'
const confirmPayment = vi.fn()
const retrievePaymentIntent = vi.fn()
const stripe = Promise.resolve({
  elements: () => ({ create: () => ({ mount() {}, destroy() {}, on() {}, off() {}, update() {} }), getElement: () => null }),
  createToken() {},
  createPaymentMethod() {},
  confirmCardPayment() {},
  confirmPayment,
  retrievePaymentIntent,
} as never)

const DEBIT = { paymentIntent: { status: 'processing' } }
const VOUCHER = { paymentIntent: { status: 'requires_action', next_action: { type: 'oxxo_display_details' } } }
const CLOSED_QR = { paymentIntent: { status: 'requires_action', next_action: { type: 'promptpay_display_qr_code' } } }
const DROPPED = { error: { type: 'api_connection_error', message: 'offline' } }
const OPEN = { paymentIntent: { status: 'requires_payment_method', next_action: null } }
const REFUSED_CARD = { error: { type: 'card_error', code: 'card_declined', message: 'no', payment_intent: { status: 'requires_payment_method' } } }

function PayButton() {
  const { confirm, status } = useCheckoutConfirm()
  const { ready } = usePaymentElement()
  return (
    <button disabled={!ready || status === 'confirming'} onClick={() => void confirm({ returnUrl: 'https://shop.example/return' })}>
      Pay
    </button>
  )
}

function Shop() {
  const { phase, clientSecret, error, submit, retry, reset, resetFailedPayment } = useCheckout()
  return (
    <>
      <p role="status">{phase}</p>
      <p data-testid="error">{error?.message}</p>
      <button onClick={() => void submit({ cartId: 'c1', currency: 'EUR', buyerCountry: 'DE' })}>Check out</button>
      <button onClick={retry}>Ask again</button>
      <button onClick={reset}>Start over</button>
      <button onClick={resetFailedPayment}>My bank refused it</button>
      {clientSecret && (
        <StripePaymentProvider publishableKey="pk_test_X" clientSecret={clientSecret} stripeOverride={stripe}>
          <PaymentElement />
          <PayButton />
        </StripePaymentProvider>
      )}
    </>
  )
}

/**
 * Answers as `startCheckout` and `getCheckoutStatus` do: with the secret as long as the payment webhook hasn't come, one order for
 * a key, and a conflict for a known key with another cart.
 */
function server() {
  let cart = 'one book'
  const orders = new Map<string, { id: string; cart: string; status: CheckoutStatus }>()
  const secretOf = (id: string) => (id === 'o1' ? SECRET : `pi_${id}_secret_x`)
  const start = vi.fn<CheckoutClient['start']>(async ({ idempotencyKey }) => {
    const order = orders.get(idempotencyKey) ?? { id: `o${orders.size + 1}`, cart, status: 'charging' }
    orders.set(idempotencyKey, order)
    if (order.cart !== cart) throw new OrderIdempotencyConflictError({ idempotencyKey })
    return { orderId: order.id, clientSecret: secretOf(order.id) }
  })
  const getStatus = vi.fn<CheckoutClient['getStatus']>(async (id) => {
    const { status } = [...orders.values()].find((order) => order.id === id)!
    return status === 'charging' ? { status, clientSecret: secretOf(id) } : { status }
  })
  return {
    start, getStatus, orders,
    changeCart: () => { cart = 'two books' },
    setStatus: (status: CheckoutStatus) => { for (const order of orders.values()) order.status = status },
  }
}
type Server = ReturnType<typeof server>

const open = (client: Server) => render(<CheckoutProvider client={client} cartId="c1"><Shop /></CheckoutProvider>)
const phase = () => screen.getByRole('status').textContent
const payButton = () => screen.queryByRole<HTMLButtonElement>('button', { name: 'Pay' })
const press = (name: string) => act(async () => screen.getByRole('button', { name }).click())
/** Lets time pass, so that the checkout asks the server and shows the answer. */
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const TWO_MINUTES = 130_000

async function pay(client: Server, answer: unknown) {
  confirmPayment.mockResolvedValue(answer)
  const page = open(client)
  await press('Check out')
  await wait(50)
  expect(payButton()?.disabled).toBe(false)
  await press('Pay')
  await wait(50)
  return page
}
async function reload(page: { unmount(): void }, client: Server) {
  page.unmount()
  const next = open(client)
  await wait(50)
  return next
}

beforeEach(() => {
  vi.useFakeTimers()
  sessionStorage.clear()
  confirmPayment.mockReset()
  retrievePaymentIntent.mockReset().mockResolvedValue(OPEN)
})
afterEach(() => {
  vi.useRealTimers()
  window.history.replaceState(null, '', '/')
})

describe('after the buyer paid', () => {
  it.each([
    ['a card', { paymentIntent: { status: 'succeeded' } }],
    ['a bank debit', DEBIT],
    ['reserved money', { paymentIntent: { status: 'requires_capture' } }],
    ['a voucher', VOUCHER],
  ])('asks the server and keeps the form away, also after a reload: %s', async (_name, answer) => {
    const client = server()
    const page = await pay(client, answer)
    expect(client.getStatus).toHaveBeenCalledWith('o1')
    expect(phase()).toBe('settling')
    expect(payButton()).toBeNull()

    await reload(page, client)
    expect(phase()).toBe('settling')
    expect(payButton()).toBeNull()

    client.setStatus('paid')
    await wait(3000)
    expect(phase()).toBe('paid')
    expect(confirmPayment).toHaveBeenCalledTimes(1)
  })

  it('keeps the form away when the buyer asks again after two minutes', async () => {
    const client = server()
    await pay(client, DEBIT)
    await wait(TWO_MINUTES)
    expect(phase()).toBe('settle_timeout')
    await press('Ask again')
    await wait(50)
    expect(phase()).toBe('settling')
    expect(payButton()).toBeNull()
  })

  it.each([
    ['paid', 'paid'],
    ['partially_refunded', 'paid'],
    ['refunded', 'paid'],
    ['unfulfillable', 'unfulfillable'],
    ['failed', 'failed'],
    ['cancelled', 'failed'],
  ] as const)('ends when the server says %s, and the next checkout is a new order', async (status, expected) => {
    const client = server()
    await pay(client, DEBIT)
    client.setStatus(status)
    await wait(3000)
    expect(phase()).toBe(expected)
    await press('Start over')
    expect(phase()).toBe('idle')
    await press('Check out')
    expect(client.orders.size).toBe(2)
  })
})

describe('no second order while a payment is on its way', () => {
  it('when the buyer starts over after two minutes and checks out again', async () => {
    const client = server()
    const page = await pay(client, DEBIT)
    await wait(TWO_MINUTES)
    await press('Start over')
    expect(phase()).toBe('settle_timeout')
    await press('Check out')
    await wait(50)
    expect(phase()).toBe('settling')

    await reload(page, client)
    await press('Start over')
    await press('Check out')
    await wait(50)
    expect(phase()).toBe('settling')
    expect(payButton()).toBeNull()
    expect(client.orders.size).toBe(1)
  })

  it('when the buyer changes the cart and checks out twice', async () => {
    const client = server()
    await pay(client, DEBIT)
    await wait(TWO_MINUTES)
    client.changeCart()
    for (let i = 0; i < 2; i++) {
      await press('Check out')
      await wait(50)
    }
    expect(phase()).toBe('settling')
    expect(client.orders.size).toBe(1)
  })

  it('when the buyer starts over while the payment is being sent', async () => {
    const client = server()
    let answer!: (value: unknown) => void
    const page = await pay(client, new Promise((resolve) => { answer = resolve }))
    expect(phase()).toBe('confirming')
    client.changeCart()
    for (const button of ['Start over', 'Check out', 'Check out']) await press(button)
    expect(phase()).toBe('confirming')
    await act(async () => answer(DEBIT))
    await reload(page, client)
    expect(phase()).toBe('settling')
    expect(client.orders.size).toBe(1)
  })

  it('but the app can say that the payment failed', async () => {
    const client = server()
    await pay(client, DEBIT)
    await wait(TWO_MINUTES)
    await press('My bank refused it')
    expect(phase()).toBe('idle')
    await press('Check out')
    await wait(50)
    expect(phase()).toBe('awaiting_payment')
    expect(client.orders.size).toBe(2)
  })
})

describe('before the buyer paid', () => {
  it('the form still works for a buyer who had their card refused, also after a reload', async () => {
    const client = server()
    const page = await pay(client, REFUSED_CARD)
    expect(phase()).toBe('failed')
    expect(screen.getByTestId('error').textContent).toBe('no')
    await press('Pay')
    expect(confirmPayment).toHaveBeenCalledTimes(2)

    await reload(page, client)
    expect(phase()).toBe('awaiting_payment')
    confirmPayment.mockResolvedValue({ paymentIntent: { status: 'succeeded' } })
    await wait(50)
    await press('Pay')
    await wait(50)
    expect(phase()).toBe('settling')
    expect(client.orders.size).toBe(1)
  })

  it('the buyer can start over', async () => {
    const client = server()
    await pay(client, REFUSED_CARD)
    await press('Start over')
    expect(phase()).toBe('idle')
    expect(payButton()).toBeNull()
  })

  it('a second try after a refused card counts, also when the buyer starts over with another cart meanwhile', async () => {
    const client = server()
    let answer!: (value: unknown) => void
    confirmPayment.mockResolvedValueOnce(REFUSED_CARD).mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    const at = (version: string) => <CheckoutProvider client={client} cartId="c1" cartVersion={version}><Shop /></CheckoutProvider>
    const page = render(at('v1'))
    await press('Check out')
    await wait(50)
    await press('Pay')
    expect(phase()).toBe('failed')
    await press('Pay')
    client.changeCart()
    page.rerender(at('v2'))
    for (const button of ['Start over', 'Check out', 'Check out']) await press(button)
    expect(phase()).toBe('confirming')
    await act(async () => answer({ paymentIntent: { status: 'succeeded' } }))
    await reload(page, client)
    expect(phase()).toBe('settling')
    expect(client.orders.size).toBe(1)
  })

  it('the form goes away when the cart changed before a reload', async () => {
    const client = server()
    const at = (version: string) => <CheckoutProvider client={client} cartId="c1" cartVersion={version}><Shop /></CheckoutProvider>
    const page = render(at('v1'))
    await press('Check out')
    await wait(50)
    expect(payButton()).not.toBeNull()
    page.unmount()
    render(at('v2'))
    await wait(50)
    expect(phase()).toBe('cart_changed')
    expect(payButton()).toBeNull()
  })

  it('the form goes away when the Back button shows it after a later page was done with the order', async () => {
    const client = server()
    open(client)
    await press('Check out')
    await wait(50)
    expect(payButton()).not.toBeNull()
    clearRecord('c1')
    await act(async () => { window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true })) })
    expect(phase()).toBe('idle')
    expect(payButton()).toBeNull()
  })

  it('an order that the server gave up meanwhile makes room for a new one', async () => {
    const client = server()
    open(client)
    await press('Check out')
    await wait(50)
    client.start.mockRejectedValueOnce(new OrderNotChargeableError('o1'))
    await press('Check out')
    expect(phase()).toBe('failed')
    await press('Check out')
    await wait(50)
    expect(phase()).toBe('awaiting_payment')
    expect(client.orders.size).toBe(2)
  })

  it('"Start over" keeps an order that the server takes the payment for itself', async () => {
    const client = server()
    let answer!: (value: { orderId: string }) => void
    client.start.mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    open(client)
    await press('Check out')
    await press('Start over')
    expect(phase()).toBe('idle')
    await act(async () => answer({ orderId: 'o1' }))
    expect(phase()).toBe('settling')
  })

  it('the form goes away when the cart changes after a refused card', async () => {
    const client = server()
    confirmPayment.mockResolvedValue(REFUSED_CARD)
    const at = (version: string) => <CheckoutProvider client={client} cartId="c1" cartVersion={version}><Shop /></CheckoutProvider>
    const page = render(at('v1'))
    await press('Check out')
    await wait(50)
    await press('Pay')
    expect(payButton()).not.toBeNull()
    page.rerender(at('v2'))
    expect(phase()).toBe('cart_changed')
    expect(payButton()).toBeNull()
  })
})

describe('when another tab is paying for the same cart', () => {
  it.each(['cart_changed', 'stale'] as const)('says so to a buyer who checks out again after the phase %s', async (before) => {
    const client = server()
    const at = (version: string) => <CheckoutProvider client={client} cartId="c1" cartVersion={version}><Shop /></CheckoutProvider>
    const page = render(at('v1'))
    if (before === 'stale') client.start.mockRejectedValueOnce(new CheckoutWireError('stale', { stale: { removed: ['book'], updated: [] } }))
    await press('Check out')
    await wait(50)
    if (before === 'cart_changed') page.rerender(at('v2'))
    expect(phase()).toBe(before)

    client.orders.set('key of the other tab', { id: 'o9', cart: 'one book', status: 'charging' })
    localStorage.setItem('checkout-paying:c1', JSON.stringify({ idempotencyKey: 'key of the other tab', orderId: 'o9', submitted: true }))
    await press('Check out')
    expect(phase()).toBe('settling')
    expect(client.start).toHaveBeenCalledTimes(1)
    client.setStatus('paid')
    await wait(3000)
    expect(phase()).toBe('paid')
  })
})

describe('when it is unclear if the buyer paid', () => {
  const startOverWithAnotherCart = async (client: Server) => {
    client.changeCart()
    for (const button of ['Start over', 'Check out', 'Check out']) await press(button)
    await wait(50)
  }
  const expectOneOrderOnItsWay = async (client: Server, page: { unmount(): void }) => {
    await startOverWithAnotherCart(client)
    await reload(page, client)
    expect(phase()).toBe('settling')
    expect(payButton()).toBeNull()
    expect(client.orders.size).toBe(1)
  }

  it('keeps the order while a closed QR code can still be paid, and the form works', async () => {
    const client = server()
    retrievePaymentIntent.mockResolvedValue(CLOSED_QR)
    await pay(client, CLOSED_QR)
    expect(phase()).toBe('failed')
    expect(screen.getByTestId('error').textContent).toBe("The payment wasn't finished. Please try again.")
    expect(payButton()?.disabled).toBe(false)
    await startOverWithAnotherCart(client)
    await wait(3000)
    expect(phase()).toBe('failed')
    expect(payButton()?.disabled).toBe(false)
    expect(client.orders.size).toBe(1)

    retrievePaymentIntent.mockResolvedValue(OPEN)
    await press('Check out')
    await wait(50)
    await wait(3000)
    expect(phase()).toBe('awaiting_payment')
    await press('Start over')
    expect(phase()).toBe('idle')
  })

  it('brings the form back when Stripe never answers', async () => {
    const client = server()
    retrievePaymentIntent.mockResolvedValueOnce(OPEN).mockReturnValue(new Promise(() => {}))
    await pay(client, DROPPED)
    expect(phase()).toBe('confirming')
    // One step at a time: React shows nothing new until a `wait` is over.
    await wait(15_000)
    expect(phase()).toBe('settling') // The server is asked,
    await wait(50)
    expect(phase()).toBe('confirming') // then Stripe again,
    await wait(15_000)
    expect(phase()).toBe('failed') // and then the buyer can pay the same order again.
    await press('Start over')
    expect(phase()).toBe('failed')
    expect(payButton()?.disabled).toBe(false)
    await press('Pay')
    expect(confirmPayment).toHaveBeenCalledTimes(2)
    expect(client.orders.size).toBe(1)
  })

  it('stops waiting when the server never answers', async () => {
    const client = server()
    client.getStatus.mockReturnValue(new Promise(() => {}))
    await pay(client, DEBIT)
    await wait(TWO_MINUTES + 15_000)
    expect(phase()).toBe('settle_timeout')
  })

  it('asks Stripe after the connection dropped', async () => {
    const client = server()
    retrievePaymentIntent.mockResolvedValueOnce(OPEN).mockResolvedValue(DEBIT)
    const page = await pay(client, DROPPED)
    expect(phase()).toBe('settling')
    await expectOneOrderOnItsWay(client, page)
  })

  it('asks the server and then Stripe again when Stripe has no answer', async () => {
    const client = server()
    client.getStatus.mockRejectedValueOnce(new Error('offline'))
    retrievePaymentIntent.mockResolvedValueOnce(OPEN).mockResolvedValueOnce(DROPPED).mockResolvedValue(DEBIT)
    const page = await pay(client, DROPPED)
    expect(phase()).toBe('settling')
    for (const button of ['Start over', 'Check out']) await press(button)
    expect(phase()).toBe('settling')
    expect(client.orders.size).toBe(1)

    await wait(3000)
    expect(retrievePaymentIntent.mock.calls.length).toBeGreaterThan(2)
    await expectOneOrderOnItsWay(client, page)
  })

  it('brings the form back when the connection dropped and nobody paid', async () => {
    const client = server()
    await pay(client, DROPPED)
    expect(phase()).toBe('confirming')
    await wait(3000)
    expect(phase()).toBe('failed')
    expect(payButton()?.disabled).toBe(false)
  })

  describe('and Stripe has no answer, but the server says that the order is still open', () => {
    const at = (client: Server, version: string) => (
      <CheckoutProvider client={client} cartId="c1" cartVersion={version}><Shop /></CheckoutProvider>
    )
    /** The buyer paid with version v1 of the cart, and then changed it. */
    async function changeCartMeanwhile() {
      const client = server()
      confirmPayment.mockResolvedValue(DROPPED)
      retrievePaymentIntent.mockResolvedValueOnce(OPEN).mockResolvedValue(DROPPED)
      const page = render(at(client, 'v1'))
      await press('Check out')
      await wait(50)
      await press('Pay')
      await wait(50)
      expect(phase()).toBe('failed')
      expect(screen.getByTestId('error').textContent).toContain("We couldn't find out if the payment went through.")
      page.rerender(at(client, 'v2'))
      return { client, page }
    }

    it('keeps the order when the cart changes, and when the buyer starts over', async () => {
      const { client, page } = await changeCartMeanwhile()
      expect(phase()).toBe('failed')
      await startOverWithAnotherCart(client)
      expect(phase()).toBe('failed')
      page.unmount()
      render(at(client, 'v2'))
      await wait(50)
      for (const button of ['Start over', 'Check out']) await press(button)
      await wait(50)
      expect(phase()).toBe('failed')
      expect(client.orders.size).toBe(1)

      retrievePaymentIntent.mockResolvedValue(DEBIT)
      await press('Check out')
      await wait(50)
      expect(phase()).toBe('settling')
      expect(payButton()).toBeNull()
      expect(client.orders.size).toBe(1)
    })

    it('keeps the order when the next try fails for another reason', async () => {
      const { client } = await changeCartMeanwhile()
      confirmPayment.mockResolvedValue({ error: { type: 'validation_error', code: 'incomplete_number', message: 'Your card number is incomplete.' } })
      await press('Pay')
      await wait(50)
      expect(screen.getByTestId('error').textContent).toBe('Your card number is incomplete.')
      await startOverWithAnotherCart(client)
      expect(phase()).toBe('failed')
      expect(client.orders.size).toBe(1)
    })

    it('takes the changed cart once Stripe says that nobody paid', async () => {
      const { client } = await changeCartMeanwhile()
      client.changeCart()
      retrievePaymentIntent.mockResolvedValue(OPEN)
      await press('Check out')
      await wait(50)
      expect(phase()).toBe('confirming')
      await wait(3000)
      expect(phase()).toBe('cart_changed')
      await press('Check out')
      await wait(50)
      expect(phase()).toBe('awaiting_payment')
      expect(client.orders.size).toBe(2)
    })
  })

  it('starts no second order, not even before Stripe has answered', async () => {
    const client = server()
    const page = await pay(client, {})
    let answer!: (value: unknown) => void
    retrievePaymentIntent.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    page.unmount()
    const next = open(client)
    await startOverWithAnotherCart(client)
    expect(phase()).toBe('confirming')
    await startOverWithAnotherCart(client)
    expect(phase()).toBe('confirming')
    expect(client.orders.size).toBe(1)
    await act(async () => answer(DEBIT))
    await wait(50)
    expect(phase()).toBe('settling')
    await expectOneOrderOnItsWay(client, next)
  })

  it('asks Stripe twice, because it may still be working on the payment', async () => {
    const client = server()
    const page = await pay(client, {})
    retrievePaymentIntent.mockResolvedValue(OPEN)
    const next = await reload(page, client)
    expect(phase()).toBe('confirming')
    retrievePaymentIntent.mockResolvedValue(DEBIT)
    await startOverWithAnotherCart(client)
    await wait(3000)
    expect(phase()).toBe('settling')
    await expectOneOrderOnItsWay(client, next)
  })

  it('lets the buyer start over when they left the page and did not pay', async () => {
    const client = server()
    const page = await pay(client, {})
    await reload(page, client)
    await wait(3000)
    expect(phase()).toBe('awaiting_payment')
    expect(payButton()?.disabled).toBe(false)
    await press('Start over')
    expect(phase()).toBe('idle')
  })

  it("asks Stripe when the buyer comes back without the address of the bank's page", async () => {
    const client = server()
    const page = await pay(client, {})
    expect(phase()).toBe('confirming')
    retrievePaymentIntent.mockResolvedValue(DEBIT)
    const next = await reload(page, client)
    expect(phase()).toBe('settling')
    await expectOneOrderOnItsWay(client, next)
  })

  it('asks Stripe when the Back button shows the page as it was left', async () => {
    const client = server()
    const page = await pay(client, {})
    retrievePaymentIntent.mockResolvedValue(DEBIT)
    await act(async () => { window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true })) })
    await wait(50)
    expect(phase()).toBe('settling')
    await expectOneOrderOnItsWay(client, page)
  })
})

describe('in another tab', () => {
  it('there is no second order while a payment is on its way', async () => {
    const client = server()
    const page = await pay(client, DEBIT)
    page.unmount()
    sessionStorage.clear() // Each tab has its own.
    const next = open(client)
    await wait(50)
    expect(phase()).toBe('settling')
    client.changeCart()
    for (const button of ['Start over', 'Check out']) await press(button)
    expect(client.orders.size).toBe(1)

    client.setStatus('paid')
    await wait(3000)
    expect(phase()).toBe('paid')
    next.unmount()
    open(client)
    await wait(50)
    expect(phase()).toBe('idle')
  })

  it.each([
    ['hears of it', async () => { await act(async () => { window.dispatchEvent(new Event('storage')) }) }],
    ['presses Pay', () => press('Pay')],
  ])('the form gives way to the order that is being paid when the buyer %s', async (_name, happens) => {
    const client = server()
    open(client)
    await press('Check out')
    await wait(50)
    localStorage.setItem('checkout-paying:c1', JSON.stringify({ idempotencyKey: 'other', orderId: 'other-order', unclear: true }))
    await happens()
    await wait(50)
    expect(confirmPayment).not.toHaveBeenCalled()
    expect(client.getStatus).toHaveBeenCalledWith('other-order')
    expect(phase()).toBe('settling')
    expect(payButton()).toBeNull()

    // The other tab is done with it, for example after a refused card. This one goes on with the same order.
    localStorage.removeItem('checkout-paying:c1')
    expect(loadRecord('c1')?.orderId).toBe('other-order')
  })
})

describe("back from the bank's page", () => {
  const answers = (status: string) => ({ paymentIntent: { status, next_action: null } })
  const buttonsThatStartOver = async (client: Server) => {
    client.changeCart()
    for (const button of ['Start over', 'Check out', 'Check out']) await press(button)
  }
  async function comeBack(answer: unknown, impatient = false) {
    const client = server()
    const page = await pay(client, {})
    window.history.replaceState(null, '', `/return?payment_intent=pi_1&payment_intent_client_secret=${SECRET}`)
    retrievePaymentIntent.mockReturnValue(Promise.resolve(answer))
    page.unmount()
    open(client)
    if (impatient) await buttonsThatStartOver(client)
    await wait(50)
    return client
  }

  it.each(['succeeded', 'processing'])('the form stays away when the payment is %s', async (status) => {
    const client = await comeBack(answers(status))
    expect(phase()).toBe('settling')
    expect(payButton()).toBeNull()
    await press('Start over')
    await press('Check out')
    expect(client.orders.size).toBe(1)
  })

  it('there is no second order when the buyer starts over with another cart before the server answers', async () => {
    const client = await comeBack(answers('succeeded'), true)
    expect(phase()).toBe('settling')
    expect(client.orders.size).toBe(1)
  })

  it('there is no second order when the buyer starts over with another cart while Stripe is asked', async () => {
    let answer!: (value: unknown) => void
    const client = await comeBack(new Promise((resolve) => { answer = resolve }))
    expect(phase()).toBe('confirming')
    await buttonsThatStartOver(client)
    expect(phase()).toBe('confirming')
    await act(async () => answer(answers('succeeded')))
    await wait(50)
    expect(phase()).toBe('settling')
    expect(client.orders.size).toBe(1)
  })

  it('the form is there when the bank refused', async () => {
    await comeBack(answers('requires_payment_method'))
    await wait(3000)
    expect(phase()).toBe('awaiting_payment')
    expect(payButton()?.disabled).toBe(false)
  })
})
