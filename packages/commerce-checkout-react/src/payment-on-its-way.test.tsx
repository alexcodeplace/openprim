import { PaymentElement, StripePaymentProvider, usePaymentElement } from '@openprim/billing-react'
import { act, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CheckoutProvider } from './CheckoutProvider.js'
import type { CheckoutClient } from './client.js'
import { useCheckout } from './useCheckout.js'
import { useCheckoutConfirm } from './useCheckoutConfirm.js'

const SECRET = 'pi_1_secret_x'
const confirmPayment = vi.fn()
const stripe = Promise.resolve({
  elements: () => ({ create: () => ({ mount() {}, destroy() {}, on() {}, off() {}, update() {} }), getElement: () => null }),
  createToken() {},
  createPaymentMethod() {},
  confirmCardPayment() {},
  confirmPayment,
} as never)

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
  const { phase, clientSecret, submit, retry } = useCheckout()
  return (
    <>
      <p role="status">{phase}</p>
      <button onClick={() => void submit({ cartId: 'c1', priceMode: 'inclusive', currency: 'EUR', buyerCountry: 'DE' })}>Check out</button>
      <button onClick={retry}>Ask again</button>
      {clientSecret && (
        <StripePaymentProvider publishableKey="pk_test_X" clientSecret={clientSecret} stripeOverride={stripe}>
          <PaymentElement />
          <PayButton />
        </StripePaymentProvider>
      )}
    </>
  )
}

/** Answers as `startCheckout` and `getCheckoutStatus` do: with the secret, as long as the payment webhook hasn't come. */
function server() {
  const start = vi.fn<CheckoutClient['start']>().mockResolvedValue({ orderId: 'o1', clientSecret: SECRET })
  const getStatus = vi.fn<CheckoutClient['getStatus']>().mockResolvedValue({ status: 'charging', clientSecret: SECRET })
  return { start, getStatus }
}

const open = (client: CheckoutClient) => render(<CheckoutProvider client={client} cartId="c1"><Shop /></CheckoutProvider>)
const phase = () => screen.getByRole('status').textContent
const payButton = () => screen.queryByRole<HTMLButtonElement>('button', { name: 'Pay' })
const press = (name: string) => act(async () => screen.getByRole('button', { name }).click())

async function pay(client: CheckoutClient) {
  const page = open(client)
  await press('Check out')
  await waitFor(() => expect(payButton()?.disabled).toBe(false))
  await press('Pay')
  return page
}

/** Waits until the server was asked, and the answer had time to change the page. */
async function answered({ getStatus }: { getStatus: ReturnType<typeof server>['getStatus'] }) {
  await waitFor(() => expect(getStatus).toHaveBeenCalled())
  await act(async () => { await new Promise((done) => setTimeout(done, 20)) })
}

beforeEach(() => {
  sessionStorage.clear()
  confirmPayment.mockReset()
})

describe('after the buyer paid', () => {
  it.each(['processing', 'requires_capture', 'succeeded'])('asks the server and takes the form away when Stripe says %s', async (status) => {
    confirmPayment.mockResolvedValue({ paymentIntent: { status } })
    const client = server()
    await pay(client)
    await answered(client)
    expect(client.getStatus).toHaveBeenCalledWith('o1')
    expect(phase()).toBe('settling')
    expect(payButton()).toBeNull()

    client.getStatus.mockResolvedValue({ status: 'paid' })
    await waitFor(() => expect(phase()).toBe('paid'), { timeout: 3000 })
    expect(confirmPayment).toHaveBeenCalledTimes(1)
  })

  it('keeps the form away after a reload', async () => {
    confirmPayment.mockResolvedValue({ paymentIntent: { status: 'processing' } })
    const page = await pay(server())
    page.unmount()

    const client = server()
    open(client)
    await answered(client)
    expect(phase()).toBe('settling')
    expect(payButton()).toBeNull()
  })

  it('keeps the form away when the buyer checks out again', async () => {
    confirmPayment.mockResolvedValue({ paymentIntent: { status: 'processing' } })
    const client = server()
    await pay(client)
    await press('Check out')
    await answered(client)
    expect(client.start.mock.calls[1]?.[0].idempotencyKey).toBe(client.start.mock.calls[0]?.[0].idempotencyKey)
    expect(phase()).toBe('settling')
    expect(payButton()).toBeNull()
  })

  it('keeps the form away when the buyer asks again after two minutes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      confirmPayment.mockResolvedValue({ paymentIntent: { status: 'processing' } })
      const client = server()
      await pay(client)
      await act(async () => { await vi.advanceTimersByTimeAsync(130_000) })
      expect(phase()).toBe('settle_timeout')
      client.getStatus.mockClear()
      await press('Ask again')
      await act(async () => { await vi.advanceTimersByTimeAsync(100) })
      expect(client.getStatus).toHaveBeenCalled()
      expect(phase()).toBe('settling')
      expect(payButton()).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('before the buyer paid', () => {
  it('brings the form back after a reload', async () => {
    const page = open(server())
    await press('Check out')
    await waitFor(() => expect(payButton()).not.toBeNull())
    page.unmount()

    open(server())
    await waitFor(() => expect(payButton()).not.toBeNull())
    expect(phase()).toBe('awaiting_payment')
  })

  it('brings the form back when the card was refused and the buyer checks out again', async () => {
    confirmPayment.mockResolvedValue({ error: { type: 'card_error', code: 'card_declined', message: 'no', payment_intent: { status: 'requires_payment_method' } } })
    await pay(server())
    expect(phase()).toBe('failed')
    await press('Check out')
    await waitFor(() => expect(phase()).toBe('awaiting_payment'))
    expect(payButton()).not.toBeNull()
  })
})
