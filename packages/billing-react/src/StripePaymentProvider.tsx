import { Elements, useElements, useStripe } from '@stripe/react-stripe-js'
import { loadStripe } from '@stripe/stripe-js'
import type {
  PaymentIntent,
  Stripe,
  StripeElementLocale,
  StripeElementsOptions,
  Appearance,
} from '@stripe/stripe-js'
import type { ChargeResult } from '@openprim/billing'
import { useCallback, useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react'
import { PaymentUiContext, type ConfirmPaymentOptions, type PaymentConfirmResult, type PaymentDone, type PaymentUiContextValue } from './context'
import { PaymentConfirmError, PaymentProviderError } from './errors'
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

  // Stripe adds the secret to the address when it sends the buyer back. How the payment went is not in there, so ask.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('payment_intent_client_secret') === clientSecret) setReturned('checking')
  }, [clientSecret])

  useEffect(() => {
    if (!stripe || returned !== 'checking') return
    let current = true
    void stripe.retrievePaymentIntent(clientSecret)
      .then(({ paymentIntent }) => (paymentIntent ? doneWith(paymentIntent) : null), () => null)
      .then((result) => { if (current) setReturned(result) })
    return () => { current = false }
  }, [stripe, returned, clientSecret])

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
      })
      // Stripe refuses to confirm a payment twice. That is no failure, so read what became of the first one. An older voucher
      // doesn't count then: the buyer is trying to pay in another way.
      const payment = result.paymentIntent ?? result.error?.payment_intent
      const done = payment && !(result.error && payment.status === 'requires_action') ? doneWith(payment) : null
      if (done) return done
      if (result.error) {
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
      return { kind: 'error', error: new PaymentConfirmError("The payment wasn't finished. Please try again.", 'payment_not_finished') }
    },
    [stripe, elements],
  )

  const value = useMemo(
    () => ({ ready, confirm, error: initError, returned }),
    [ready, confirm, initError, returned],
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