import { useCallback, useContext, useRef, useState } from 'react'
import { PaymentUiContext, type ConfirmPaymentOptions, type PaymentConfirmResult, type PaymentUiContextValue } from './context'
import { PaymentConfirmError, PaymentProviderError } from './errors'

type Status = 'idle' | 'confirming' | 'processing' | 'succeeded' | 'error'

export function useConfirmPayment(): {
  confirm: (opts: ConfirmPaymentOptions) => Promise<PaymentConfirmResult>
  /**
   * Client-side success ONLY — NOT settlement. Fulfillment requires the server webhook;
   * navigate to server-truth order status, never render fulfillment off `succeeded` alone.
   * `processing`: the payment is on its way, so don't ask the buyer to pay again.
   */
  status: 'idle' | 'confirming' | 'processing' | 'succeeded' | 'error'
  error: PaymentConfirmError | null
  /** For a buyer who comes back: `checking` after their bank's page, then the result if they paid. `status` says the same. */
  returned: NonNullable<PaymentUiContextValue['returned']> | null
  /** Asks the PSP what became of a payment that was sent. `null`: nobody paid. Rejects when there is no answer yet. */
  check: PaymentUiContextValue['check']
} {
  const ctx = useContext(PaymentUiContext)
  if (!ctx) {
    throw new PaymentProviderError('useConfirmPayment must be used inside a payment provider (e.g. StripePaymentProvider).')
  }
  const [status, setStatus] = useState<Status>('idle')
  const [error, setError] = useState<PaymentConfirmError | null>(null)
  const inFlight = useRef<Promise<PaymentConfirmResult> | null>(null)
  // Keep the latest context confirm in a ref so `confirm` identity stays stable (memoized-child safety).
  const ctxConfirm = useRef(ctx.confirm)
  ctxConfirm.current = ctx.confirm

  const confirm = useCallback((opts: ConfirmPaymentOptions): Promise<PaymentConfirmResult> => {
    // Double-submit guard (UX): ignore while a confirm is in flight. The PSP PaymentIntent
    // lifecycle is the real double-charge defense; this just avoids a redundant round-trip.
    if (inFlight.current) return inFlight.current
    setStatus('confirming')
    setError(null)
    const p = (async (): Promise<PaymentConfirmResult> => {
      try {
        const res = await ctxConfirm.current(opts)
        if (res.kind === 'succeeded' || res.kind === 'processing') setStatus(res.kind)
        else if (res.kind === 'error') {
          setStatus('error')
          setError(res.error)
        }
        // requires_redirect keeps confirming while the provider navigates away.
        return res
      } catch {
        const failure = new PaymentConfirmError('Payment confirmation could not be completed.', 'payment_confirmation_failed')
        setStatus('error')
        setError(failure)
        return { kind: 'error', error: failure }
      }
    })().finally(() => {
      inFlight.current = null
    })
    inFlight.current = p
    return p
  }, [])

  const returned = ctx.returned ?? null
  return { confirm, status: returned === 'checking' ? 'confirming' : (returned?.kind ?? status), error, returned, check: ctx.check }
}