import { useContext } from 'react'
import { CheckoutContext, type CheckoutPhase, type CheckoutState } from './context.js'
import type { CheckoutStartInput } from './client.js'
import { CheckoutProviderError } from './errors.js'
import type { StaleSplit } from '@openprim/commerce-checkout'
import type { CheckoutWireError, PaymentConfirmError } from './errors.js'

export function useCheckout(): {
  phase: CheckoutPhase
  orderId: string | null
  clientSecret: string | null
  stale: StaleSplit | null
  /** What the order costs now, with the phase `total_changed`. Show it, and when the buyer agrees, call `submit` with it as `total`. */
  total: bigint | null
  error: CheckoutWireError | PaymentConfirmError | null
  submit: (input: Omit<CheckoutStartInput, 'idempotencyKey'>) => Promise<void>
  /** Forgets the order and starts over. Does nothing while a payment is on its way or unclear: a second order could be paid, too. */
  reset: () => void
  /** `reset` for a payment that you know has failed, although your server still waits for it. Otherwise the buyer can pay twice. */
  resetFailedPayment: () => void
  retry: () => void
} {
  const ctx = useContext(CheckoutContext)
  if (!ctx) throw new CheckoutProviderError('useCheckout')
  const s: CheckoutState = ctx.state
  return {
    phase: s.phase,
    orderId: s.orderId,
    clientSecret: s.clientSecret,
    stale: s.stale,
    total: s.total,
    error: s.error,
    submit: ctx.submit,
    reset: ctx.reset,
    resetFailedPayment: ctx.resetFailedPayment,
    retry: ctx.retry,
  }
}