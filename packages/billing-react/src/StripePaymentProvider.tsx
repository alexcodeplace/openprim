import { Elements, useElements, useStripe } from '@stripe/react-stripe-js'
import { loadStripe } from '@stripe/stripe-js'
import type {
  PaymentIntent,
  Stripe,
  StripeError,
  StripeElementLocale,
  StripeElementsOptions,
  Appearance,
} from '@stripe/stripe-js'
import type { ChargeResult } from '@openprim/billing'
import { useCallback, useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react'
import { PaymentUiContext, type ConfirmPaymentOptions, type PaymentConfirmResult, type PaymentDone, type PaymentUiContextValue } from './context'
import { PaymentConfirmError, PaymentProviderError, isPaymentConfirmError } from './errors'
import { assertClientSecretShape, assertPublishableKey } from './guards'

export interface StripePaymentProviderProps {
  /** Stripe publishable key (pk_test_… / pk_live_…). PUBLIC — safe in the client bundle. */
  publishableKey: string
  /**
   * Per-PaymentIntent client secret from checkout start (billing ChargeResult.requires_client_action).
   * Client-safe. This is the PaymentIntent IDENTITY: the provider internally keys the Elements group
   * to it, so passing a NEW clientSecret auto-remounts the card field for the new intent — pass it
   * as a normal prop, no manual `key=` needed. A change clears the card field (correct: card data
   * lives in Stripe's iframe and is intrinsically unpreservable across a new intent).
   */
  clientSecret: Extract<ChargeResult, { kind: 'requires_client_action' }>['clientSecret']
  /** Optional Elements appearance (token-driven, see spec §6). */
  appearance?: Appearance
  /** Optional Elements locale. */
  locale?: StripeElementLocale
  /** TEST-ONLY seam — a resolved/stub Stripe so jsdom tests never hit the network. */
  stripeOverride?: PromiseLike<Stripe | null>
  children: ReactNode
}

/** The buyer has a voucher or bank details to pay with later, or gets an email to confirm their account. */
const PAYS_LATER = new Set([
  'boleto_display_details',
  'konbini_display_details',
  'multibanco_display_details',
  'oxxo_display_details',
  'display_bank_transfer_instructions',
  'verify_with_microdeposits',
])

/** How long Stripe can take to say how a payment stands. After that it counts as no answer. */
const ANSWER_MS = 15_000

const notFinished = () => new PaymentConfirmError("The payment wasn't finished. Please try again.", 'payment_not_finished')

/** `null` when the buyer still has to do something here, for example after closing a QR code that they didn't pay. */
function doneWith({ status, next_action: action }: PaymentIntent): PaymentDone | null {
  if (status === 'succeeded') return { kind: 'succeeded' }
  if (status === 'processing' || status === 'requires_capture') return { kind: 'processing' }
  return status === 'requires_action' && action && PAYS_LATER.has(action.type) ? { kind: 'processing' } : null
}

function StripePaymentUiBridge({
  children,
  clientSecret,
  stripePromise,
}: {
  children: ReactNode
  clientSecret: string
  stripePromise: PromiseLike<Stripe | null>
}): ReactElement {
  const stripe = useStripe()
  const elements = useElements()
  const [initError, setInitError] = useState<PaymentProviderError | null>(null)
  const [returned, setReturned] = useState<PaymentUiContextValue['returned']>(null)

  /**
   * How the payment stands at Stripe. `null`: nobody paid, and nobody can without this form. Rejects when there is no answer, and
   * while the buyer can still finish the payment elsewhere: in their bank's app, or with a QR code that they scanned.
   */
  const ask = useCallback(async (): Promise<PaymentDone | null> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const answer = await Promise.race([
      Promise.resolve(stripePromise).then((loaded) => loaded?.retrievePaymentIntent(clientSecret)).catch(() => undefined),
      new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), ANSWER_MS) }),
    ])
    clearTimeout(timer)
    if (!answer?.paymentIntent) {
      throw new PaymentConfirmError("We couldn't find out if the payment went through. Try again here: you won't pay twice.", 'payment_unknown')
    }
    const done = doneWith(answer.paymentIntent)
    if (!done && answer.paymentIntent.status === 'requires_action') throw notFinished()
    return done
  }, [stripePromise, clientSecret])

  /** After a payment was sent: Stripe may still be working on it, so "nobody paid" only counts when it says so twice. */
  const check = useCallback(async (): Promise<PaymentDone | null> => {
    const now = await ask().catch((error: unknown) => {
      if (isPaymentConfirmError(error) && error.code === 'payment_not_finished') return null
      throw error
    })
    if (now) return now
    await new Promise((resolve) => { setTimeout(resolve, 3000) })
    return ask()
  }, [ask])

  // Stripe adds the secret to the address when it sends the buyer back. The form waits for the answer then.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('payment_intent_client_secret') === clientSecret) setReturned('checking')
  }, [clientSecret])

  // Always ask once: with the Back button or a link of the shop, the buyer comes back without that address.
  useEffect(() => {
    if (!stripe) return
    let current = true
    void ask().catch(() => null).then((result) => { if (current) setReturned(result) })
    return () => { current = false }
  }, [stripe, ask])

  useEffect(() => {
    let current = true
    setInitError(null)
    void Promise.resolve(stripePromise).then((value) => {
      if (current && value === null) {
        setInitError(new PaymentProviderError('billing-react: Stripe failed to load.'))
        setReturned(null)
      }
    })
    return () => { current = false }
  }, [stripePromise])

  const ready = !!stripe && !!elements && !returned

  const confirm = useCallback(
    async (opts: ConfirmPaymentOptions): Promise<PaymentConfirmResult> => {
      if (!stripe || !elements) {
        throw new PaymentProviderError('billing-react: Stripe is not ready.')
      }
      const result = await stripe.confirmPayment({
        elements,
        confirmParams: { return_url: opts.returnUrl },
        redirect: 'if_required',
      }).catch((): { paymentIntent?: undefined; error: StripeError } => ({
        error: { type: 'api_connection_error', message: "The payment couldn't be sent. Please try again." },
      }))
      // Stripe refuses to confirm a payment twice. That is no failure, so read what became of the first one. An older voucher
      // doesn't count then: the buyer is trying to pay in another way.
      const payment = result.paymentIntent ?? result.error?.payment_intent
      const done = payment && !(result.error && payment.status === 'requires_action') ? doneWith(payment) : null
      if (done) return done
      if (result.error) {
        // Without the payment in the answer, Stripe may have it all the same: the connection dropped, for example. Only a mistake in
        // the form is found before anything is sent.
        if (!payment && result.error.type !== 'validation_error') {
          try {
            const lost = result.error.type === 'api_connection_error' || result.error.type === 'api_error'
            const now = await (lost ? check() : ask())
            if (now) return now
          } catch (error) {
            return { kind: 'error', error: error as PaymentConfirmError }
          }
        }
        return {
          kind: 'error',
          error: new PaymentConfirmError(
            result.error.message ?? 'payment failed',
            result.error.code ?? result.error.type ?? 'payment_failed',
          ),
        }
      }
      if (!payment) return { kind: 'requires_redirect' }
      // The next try confirms the same payment, so it can't charge twice.
      return { kind: 'error', error: notFinished() }
    },
    [stripe, elements, ask, check],
  )

  const value = useMemo(
    () => ({ ready, confirm, check, error: initError, returned }),
    [ready, confirm, check, initError, returned],
  )

  return <PaymentUiContext.Provider value={value}>{children}</PaymentUiContext.Provider>
}

export function StripePaymentProvider({
  publishableKey,
  clientSecret,
  appearance,
  locale,
  stripeOverride,
  children,
}: StripePaymentProviderProps): ReactElement {
  // Fail closed at the trust boundary BEFORE any Stripe call.
  assertPublishableKey(publishableKey)
  assertClientSecretShape(clientSecret)

  // Stable Stripe instance keyed to publishableKey — a new instance per render remounts Elements.
  const stripe = useMemo<PromiseLike<Stripe | null>>(
    () => Promise.resolve(stripeOverride ?? loadStripe(publishableKey)).catch(() => null),
    [publishableKey, stripeOverride],
  )

  const options = useMemo<StripeElementsOptions>(
    () => ({ clientSecret, appearance, locale }),
    [clientSecret, appearance, locale],
  )

  return (
    <Elements stripe={stripe} options={options} key={clientSecret}>
      <StripePaymentUiBridge clientSecret={clientSecret} stripePromise={stripe}>{children}</StripePaymentUiBridge>
    </Elements>
  )
}