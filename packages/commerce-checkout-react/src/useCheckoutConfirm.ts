import { useCallback, useContext, useEffect, useRef } from 'react'
import { useConfirmPayment } from '@openprim/billing-react'
import { CheckoutContext } from './context.js'
import { CheckoutProviderError, isPaymentConfirmError } from './errors.js'
import { markPayment, paymentOnItsWay } from './idempotency.js'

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
  // The newest state, also for an app that kept `confirm` while it waited for something else. `null` when the form is gone.
  const latest = useRef<typeof state | null>(null)
  // While drawing too, so that a click in the moment the form appears finds it.
  latest.current = state
  useEffect(() => { latest.current = state })
  useEffect(() => () => { latest.current = null }, [])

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
    // A form that can't ask leaves it to the server.
    void (check ? check() : Promise.reject(new Error('No check'))).then(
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
    const now = latest.current
    if (!now?.clientSecret || !now.orderId || (now.phase !== 'awaiting_payment' && now.phase !== 'failed')) return
    if (confirming.current) return
    const { orderId, unclear: sentBefore } = now
    // Another tab can be paying for another order of this cart.
    const paying = paymentOnItsWay(cartId)
    if (paying && paying.orderId !== orderId) {
      dispatch({ type: 'SETTLING', ...paying })
      return
    }
    confirming.current = true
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
        if (error?.code === 'payment_unknown' || error?.code === 'payment_confirmation_failed') {
          // Ask the server. When the form comes back, it asks the PSP again.
          dispatch({ type: 'SETTLING', orderId, unclear: true })
        } else {
          // An unfinished payment can still go through, in the app of a bank for example. If an earlier try is still unclear, this error
          // doesn't answer that ("The card number is incomplete", for example), so ask.
          const earlier = error?.code === 'payment_not_finished' ? 'open'
            : !sentBefore ? null
              : check ? await check().catch(() => 'open' as const) : 'open'
          if (earlier === 'open') {
            dispatch({ type: 'FAILED', error, orderId, unclear: true })
          } else if (earlier) {
            markPayment(cartId, orderId, { submitted: true })
            dispatch({ type: 'SETTLING', orderId, submitted: true, unclear: false })
          } else {
            markPayment(cartId, orderId, {})
            dispatch({ type: 'FAILED', error, orderId })
          }
        }
      }
      // requires_redirect: leave phase 'confirming' — the browser is navigating away.
    } finally {
      confirming.current = false
    }
  }, [cartId, check, confirmPayment, dispatch])

  return { confirm, status: phase === 'confirming' && status === 'idle' ? 'confirming' : status }
}