import { useCallback, useEffect, useMemo, useReducer, useRef, type ReactElement } from 'react'
import {
  CheckoutContext,
  checkoutReducer,
  initialState,
  type CheckoutContextValue,
} from './context.js'
import { isCheckoutRequestConflictError } from '@openprim/commerce-checkout'
import type { CheckoutClient, CheckoutStartInput } from './client.js'
import { ensureKey, persistRecord, clearRecord, loadRecord, paymentOnItsWay, type PaymentOnItsWay } from './idempotency.js'
import {
  isCheckoutWireError,
  isCheckoutValidationError,
  isOrderIdempotencyConflictError,
  isOrderNotChargeableError,
} from './errors.js'

const POLL_BACKOFF_MS = [1000, 2000, 4000, 8000] as const
const POLL_BUDGET_MS = 120_000
/** A status request that takes longer counts as no answer, so that a hanging one doesn't stop the checkout. */
const STATUS_ANSWER_MS = 15_000

function within<T>(ms: number, answer: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('No answer in time')), ms) })
  return Promise.race([answer, late]).finally(() => clearTimeout(timer))
}

const TERMINAL_SUCCESS = new Set(['paid', 'fulfilled', 'completed', 'partially_refunded', 'refunded'])
const TERMINAL_FAILURE = new Set(['failed', 'cancelled'])

export function CheckoutProvider(props: {
  client: CheckoutClient
  cartId: string
  cartVersion?: string | number
  makeIdempotencyKey?: () => string
  children: React.ReactNode
}): ReactElement {
  const { client, cartId, cartVersion, makeIdempotencyKey, children } = props
  const [state, dispatch] = useReducer(checkoutReducer, initialState)
  const submitting = useRef(false)
  const cartVersionRef = useRef(cartVersion)
  const attemptEpoch = useRef(0)

  const stateRef = useRef(state)
  stateRef.current = state

  useEffect(() => {
    cartVersionRef.current = cartVersion
  })

  /** Is a payment being sent, or is it unclear if there was one? A buyer who comes back from their bank's page may have paid. */
  const isBusy = useCallback(() => stateRef.current.phase === 'confirming' || stateRef.current.phase === 'settling', [])

  /** The order that the buyer paid for, or may have paid for, in this tab or another one, until somebody knows how it ended. */
  const onItsWay = useCallback((): PaymentOnItsWay | null => {
    const { orderId, submitted, unclear, mintCartVersion } = stateRef.current
    if (orderId && (submitted || unclear)) return { orderId, submitted, unclear, mintCartVersion: mintCartVersion ?? undefined }
    return paymentOnItsWay(cartId)
  }, [cartId])

  /** Asks the server about the order that the browser remembers. */
  const resume = useCallback(() => {
    const rec = loadRecord(cartId)
    if (!rec?.orderId) return
    const { orderId, submitted, unclear, mintCartVersion } = rec
    dispatch({ type: 'SETTLING', orderId, submitted: !!submitted, unclear: !!unclear, mintCartVersion })
  }, [cartId])

  /** Forgets an order that is over, but not another one that somebody is paying for. */
  const forget = useCallback((orderId?: string) => {
    const paying = paymentOnItsWay(cartId)
    if (!paying || paying.orderId === orderId) clearRecord(cartId)
  }, [cartId])

  /** The order is for another cart than the buyer has now. It goes, unless somebody is paying for it. */
  const dropOrder = useCallback(() => {
    const paying = onItsWay()
    if (paying) {
      dispatch({ type: 'SETTLING', ...paying })
    } else {
      clearRecord(cartId)
      dispatch({ type: 'CART_CHANGED' })
    }
  }, [cartId, onItsWay])

  // Resume on mount: a persisted record + a non-terminal order → re-enter settling.
  useEffect(() => {
    resume()
    // mount-only resume; cartId is stable per provider instance
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    /** The form is there, and nothing was sent from it. */
    const formIsOpen = () => !!stateRef.current.clientSecret && !stateRef.current.unclear
    // Another tab sent a payment for this cart.
    const payingElsewhere = () => {
      if (formIsOpen() && paymentOnItsWay(cartId)) resume()
    }
    // With the Back button, the browser can show this page as it was left: still `confirming`, or with the form of an order that a
    // later page paid or dropped.
    const comeBack = (event: PageTransitionEvent) => {
      const { phase, orderId } = stateRef.current
      if (!event.persisted || !orderId) return
      if (phase === 'confirming') {
        dispatch({ type: 'SETTLING', orderId })
      } else if (formIsOpen() && loadRecord(cartId)?.orderId !== orderId) {
        dispatch({ type: 'RESET' })
        resume()
      } else {
        payingElsewhere()
      }
    }
    window.addEventListener('pageshow', comeBack)
    window.addEventListener('storage', payingElsewhere)
    return () => {
      window.removeEventListener('pageshow', comeBack)
      window.removeEventListener('storage', payingElsewhere)
    }
  }, [cartId, resume])

  const submit = useCallback(
    async (input: Omit<CheckoutStartInput, 'idempotencyKey'>): Promise<void> => {
      if (submitting.current || isBusy()) return
      // Also when the cart changed: a second order could be paid while the first payment is on its way.
      const paidOrder = onItsWay()
      if (paidOrder) {
        // From every phase, also when the cart changed: the buyer reads that a payment is on its way, and not nothing.
        dispatch({ type: 'SUBMIT_START' })
        dispatch({ type: 'SETTLING', ...paidOrder })
        return
      }
      submitting.current = true
      const epoch = ++attemptEpoch.current
      const mintVersion = cartVersion
      dispatch({ type: 'SUBMIT_START', cartVersion })
      try {
        const idempotencyKey = ensureKey(cartId, makeIdempotencyKey)
        const res = await client.start({ ...input, idempotencyKey })
        // "Start over" meanwhile drops the order. Without a secret the server takes the payment itself, so that order stays.
        if (attemptEpoch.current !== epoch && res.clientSecret) return
        if (res.clientSecret) {
          const changed = cartVersionRef.current !== undefined && cartVersionRef.current !== mintVersion
          if (changed || onItsWay()) {
            dropOrder()
          } else {
            persistRecord(cartId, {
              idempotencyKey,
              orderId: res.orderId,
              clientSecret: res.clientSecret,
              mintCartVersion: mintVersion,
            })
            dispatch({ type: 'AWAIT_PAYMENT', orderId: res.orderId, clientSecret: res.clientSecret })
          }
        } else {
          persistRecord(cartId, { idempotencyKey, orderId: res.orderId, mintCartVersion: mintVersion })
          dispatch({ type: 'SETTLING', orderId: res.orderId })
        }
      } catch (e) {
        if (attemptEpoch.current !== epoch) return
        if (isCheckoutWireError(e) && e.stale) {
          dispatch({ type: 'STALE', stale: e.stale })
        } else if (isCheckoutValidationError(e) && e.reason === 'STALE_ITEMS' && e.stale) {
          dispatch({ type: 'STALE', stale: e.stale })
        } else if ((isCheckoutWireError(e) || isCheckoutValidationError(e)) && e.total !== undefined) {
          dispatch({ type: 'TOTAL_CHANGED', total: e.total }) // there is no order, so the next submit keeps the key
        } else if (isOrderIdempotencyConflictError(e) || isCheckoutRequestConflictError(e)) {
          dropOrder() // cart diverged under a live key → next submit's ensureKey mints fresh
        } else {
          if (isOrderNotChargeableError(e)) forget() // the order failed meanwhile → the next submit starts a new one
          dispatch({ type: 'FAILED', error: isCheckoutWireError(e) ? e : null })
        }
      } finally {
        submitting.current = false
      }
    },
    [client, cartId, cartVersion, makeIdempotencyKey, isBusy, onItsWay, dropOrder, forget],
  )

  const resetFailedPayment = useCallback(() => {
    attemptEpoch.current++
    clearRecord(cartId)
    dispatch({ type: 'RESET' })
  }, [cartId])

  const reset = useCallback(() => {
    if (!isBusy() && !onItsWay()) resetFailedPayment()
  }, [isBusy, onItsWay, resetFailedPayment])

  const retry = useCallback(() => {
    if (state.phase === 'settle_timeout') resume()
  }, [resume, state.phase])

  // Proactive cart-change guard (§0.1 layer a + a.1): unmount stale PaymentElement when cart diverges.
  // awaiting_payment, or failed while the form still works. Never during confirming, or while nobody knows if the buyer paid:
  // the charge may be committed at the PSP, and a second order would be a double charge.
  useEffect(() => {
    if (
      state.clientSecret &&
      !state.unclear &&
      (state.phase === 'awaiting_payment' || state.phase === 'failed') &&
      cartVersion !== undefined &&
      state.mintCartVersion !== null &&
      state.mintCartVersion !== cartVersion
    ) {
      dropOrder()
    }
  }, [cartVersion, state.clientSecret, state.unclear, state.phase, state.mintCartVersion, dropOrder])

  // THE single settle-poll effect — lives here, in the provider singleton, never in a hook.
  // Reacts to phase==='settling'; polls getStatus with backoff to a terminal status.
  useEffect(() => {
    if (state.phase !== 'settling' || !state.orderId) return
    let cancelled = false
    let attempt = 0
    const started = Date.now()
    const orderId = state.orderId
    // This tab goes on with the order, also when the tab that it comes from forgets it.
    const remembered = loadRecord(cartId)
    if (remembered?.orderId === orderId) persistRecord(cartId, remembered)

    const tick = async (): Promise<void> => {
      if (cancelled) return
      try {
        const res = await within(STATUS_ANSWER_MS, client.getStatus(orderId))
        if (cancelled) return
        if (TERMINAL_SUCCESS.has(res.status)) {
          forget(orderId)
          dispatch({ type: 'PAID' })
          return
        }
        if (res.status === 'unfulfillable') {
          forget(orderId)
          dispatch({ type: 'UNFULFILLABLE' })
          return
        }
        if (TERMINAL_FAILURE.has(res.status)) {
          forget(orderId) // nobody can pay this order any more → the next submit mints a fresh key
          dispatch({ type: 'FAILED', error: null })
          return
        }
        if (res.clientSecret && !state.submitted) {
          // The buyer reloaded the page before paying → back to awaiting_payment
          dispatch({ type: 'AWAIT_PAYMENT', orderId, clientSecret: res.clientSecret })
          return
        }
      } catch {
        // transient transport error — keep polling within the budget
      }
      if (Date.now() - started >= POLL_BUDGET_MS) {
        if (!cancelled) dispatch({ type: 'SETTLE_TIMEOUT' })
        return
      }
      const delay = POLL_BACKOFF_MS[Math.min(attempt, POLL_BACKOFF_MS.length - 1)]
      attempt += 1
      timer = setTimeout(() => void tick(), delay)
    }

    let timer = setTimeout(() => void tick(), 0)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [state.phase, state.orderId, state.submitted, client, cartId, forget])

  const value = useMemo<CheckoutContextValue>(
    () => ({ state, client, cartId, makeIdempotencyKey, dispatch, submit, reset, resetFailedPayment, retry }),
    [state, client, cartId, makeIdempotencyKey, submit, reset, resetFailedPayment, retry],
  )

  return <CheckoutContext.Provider value={value}>{children}</CheckoutContext.Provider>
}