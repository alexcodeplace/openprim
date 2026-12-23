import { useCallback, useContext, useEffect, useRef } from 'react'
import { useConfirmPayment } from '@openprim/billing-react'
import { CheckoutContext } from './context.js'
import { CheckoutProviderError, isPaymentConfirmError } from './errors.js'
import { markSubmitted } from './idempotency.js'

export function useCheckoutConfirm(): {
  confirm: (opts: { returnUrl: string }) => Promise<void>
  status: 'idle' | 'confirming' | 'processing' | 'succeeded' | 'error'
} {
  const ctx = useContext(CheckoutContext)
  if (!ctx) throw new CheckoutProviderError('useCheckoutConfirm')
  // Throws here (billing-react contract) if no PaymentUiContext — the intended guard
  // that this hook runs only inside the host's StripePaymentProvider subtree.
  const { confirm: confirmPayment, status, returned } = useConfirmPayment()
  const { cartId, dispatch, state } = ctx
  const confirming = useRef(false)

  // The buyer comes back from their bank's page. `confirming` while the PSP is asked how the payment went, so that nobody can start
  // a second order. If they paid, the server may not know yet, but the form isn't needed any more.
  const checking = useRef(false)
  const { phase, orderId: openOrder, clientSecret } = state
  useEffect(() => {
    if (!openOrder || !clientSecret) return
    if (returned === 'checking') {
      checking.current = true
      if (phase === 'awaiting_payment') dispatch({ type: 'CONFIRMING' })
    } else if (returned) {
      markSubmitted(cartId)
      dispatch({ type: 'SETTLING', orderId: openOrder, submitted: true })
    } else if (checking.current) {
      checking.current = false
      if (phase === 'confirming') dispatch({ type: 'AWAIT_PAYMENT', orderId: openOrder, clientSecret })
    }
  }, [cartId, clientSecret, dispatch, openOrder, phase, returned])

  const confirm = useCallback(async (opts: { returnUrl: string }): Promise<void> => {
    // Guard: only act while the form is there (§6). A confirm() before submit, after the phase
    // moved on, or while another confirm is in flight is a no-op — never a stray/double charge.
    // After a refused card the secret is still there, and the next try confirms the same payment.
    if (!state.clientSecret || !state.orderId || (state.phase !== 'awaiting_payment' && state.phase !== 'failed')) return
    if (confirming.current) return
    confirming.current = true
    const orderId = state.orderId
    dispatch({ type: 'CONFIRMING' })
    try {
      // billing-react's ConfirmPaymentOptions = { returnUrl }. The PSP clientSecret is NOT
      // threaded here — it already lives in PaymentUiContext (mounted off the persisted secret).
      const res = await confirmPayment({ returnUrl: opts.returnUrl })
      if (res.kind === 'succeeded' || res.kind === 'processing') {
        // Money-truth (§9): client success ≠ settlement. Go to settling; the provider poll
        // surfaces 'paid' only off a server-terminal status.
        markSubmitted(cartId)
        dispatch({ type: 'SETTLING', orderId, submitted: true })
      } else if (res.kind === 'error') {
        const error = isPaymentConfirmError(res.error) ? res.error : null
        // Nobody knows if the buyer paid, so ask the server. When the form comes back, it asks the PSP again.
        dispatch(error?.code === 'payment_unknown' ? { type: 'SETTLING', orderId } : { type: 'FAILED', error })
      }
      // requires_redirect: leave phase 'confirming' — the browser is navigating away.
    } finally {
      confirming.current = false
    }
  }, [cartId, confirmPayment, dispatch, state.clientSecret, state.orderId, state.phase])

  return { confirm, status }
}