import { useCallback, useContext, useEffect, useRef } from 'react'
import { useConfirmPayment } from '@openprim/billing-react'
import { CheckoutContext } from './context.js'
import { CheckoutProviderError, isPaymentConfirmError } from './errors.js'
import { markPayment } from './idempotency.js'

export function useCheckoutConfirm(): {
  confirm: (opts: { returnUrl: string }) => Promise<void>
  status: 'idle' | 'confirming' | 'processing' | 'succeeded' | 'error'
} {
  const ctx = useContext(CheckoutContext)
  if (!ctx) throw new CheckoutProviderError('useCheckoutConfirm')
  // Throws here (billing-react contract) if no PaymentUiContext — the intended guard
  // that this hook runs only inside the host's StripePaymentProvider subtree.
  const { confirm: confirmPayment, check, status, returned } = useConfirmPayment()
  const { cartId, dispatch, state } = ctx
  const confirming = useRef(false)

  const { phase, orderId: openOrder, clientSecret, unclear } = state

  // The buyer paid on their bank's page, for example. The server may not know yet, but the form isn't needed any more.
  const paidOrder = clientSecret && returned && returned !== 'checking' ? openOrder : null
  useEffect(() => {
    if (!paidOrder) return
    markPayment(cartId, paidOrder, { submitted: true })
    dispatch({ type: 'SETTLING', orderId: paidOrder, submitted: true, unclear: false })
  }, [cartId, dispatch, paidOrder])

  // A payment was sent, and then the buyer left the page or the connection dropped. Ask how it went before they can pay again.
  const asking = useRef(false)
  useEffect(() => {
    if (phase !== 'awaiting_payment' || !unclear || !openOrder || asking.current) return
    asking.current = true
    dispatch({ type: 'CONFIRMING' })
    void Promise.resolve(check?.() ?? null).then(
      (paid) => {
        markPayment(cartId, openOrder, paid ? { submitted: true } : {})
        dispatch(paid ? { type: 'SETTLING', orderId: openOrder, submitted: true, unclear: false } : { type: 'NOT_PAID', orderId: openOrder })
      },
      (error: unknown) => {
        dispatch({ type: 'FAILED', error: isPaymentConfirmError(error) ? error : null, orderId: openOrder, unclear: true })
      },
    ).finally(() => { asking.current = false })
  }, [cartId, check, dispatch, openOrder, phase, unclear])

  const confirm = useCallback(async (opts: { returnUrl: string }): Promise<void> => {
    // Guard: only act while the form is there (§6). A confirm() before submit, after the phase
    // moved on, or while another confirm is in flight is a no-op — never a stray/double charge.
    // After a refused card the secret is still there, and the next try confirms the same payment.
    if (!state.clientSecret || !state.orderId || (state.phase !== 'awaiting_payment' && state.phase !== 'failed')) return
    if (confirming.current) return
    confirming.current = true
    const orderId = state.orderId
    // Until there is an answer. When the browser goes to the bank's page, it never comes here.
    markPayment(cartId, orderId, { unclear: true })
    dispatch({ type: 'CONFIRMING' })
    try {
      // billing-react's ConfirmPaymentOptions = { returnUrl }. The PSP clientSecret is NOT
      // threaded here — it already lives in PaymentUiContext (mounted off the persisted secret).
      const res = await confirmPayment({ returnUrl: opts.returnUrl })
      if (res.kind === 'succeeded' || res.kind === 'processing') {
        // Money-truth (§9): client success ≠ settlement. Go to settling; the provider poll
        // surfaces 'paid' only off a server-terminal status.
        markPayment(cartId, orderId, { submitted: true })
        dispatch({ type: 'SETTLING', orderId, submitted: true, unclear: false })
      } else if (res.kind === 'error') {
        const error = isPaymentConfirmError(res.error) ? res.error : null
        if (error?.code === 'payment_unknown') {
          // Ask the server. When the form comes back, it asks the PSP again.
          dispatch({ type: 'SETTLING', orderId, unclear: true })
        } else {
          // If an earlier try is still unclear, this error doesn't answer that. "The card number is incomplete", for example.
          markPayment(cartId, orderId, { unclear: state.unclear })
          dispatch({ type: 'FAILED', error, orderId, unclear: state.unclear })
        }
      }
      // requires_redirect: leave phase 'confirming' — the browser is navigating away.
    } finally {
      confirming.current = false
    }
  }, [cartId, confirmPayment, dispatch, state.clientSecret, state.orderId, state.phase, state.unclear])

  return { confirm, status: phase === 'confirming' && status === 'idle' ? 'confirming' : status }
}