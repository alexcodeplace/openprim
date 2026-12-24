import { createContext } from 'react'
import type { CheckoutClient, CheckoutStartInput } from './client.js'
import type { CheckoutWireError, PaymentConfirmError } from './errors.js'
import type { StaleSplit } from '@openprim/commerce-checkout'

export type CheckoutPhase =
  | 'idle'
  | 'starting'
  | 'awaiting_payment'
  | 'confirming'
  | 'settling'
  | 'settle_timeout'
  | 'cart_changed'
  | 'paid'
  | 'unfulfillable'
  | 'failed'
  | 'stale'
  | 'total_changed'

export type CheckoutState = {
  phase: CheckoutPhase
  orderId: string | null
  clientSecret: string | null
  mintCartVersion: string | number | null
  /** The buyer paid. The server says `charging` and sends the secret until the webhook comes, but the form must not come back. */
  submitted: boolean
  /** A payment was sent, and nobody knows yet how it went. Until somebody does, there is no second order. */
  unclear: boolean
  stale: StaleSplit | null
  /** What the order costs now, when the buyer saw another total. */
  total: bigint | null
  error: CheckoutWireError | PaymentConfirmError | null
}

export const initialState: CheckoutState = {
  phase: 'idle',
  orderId: null,
  clientSecret: null,
  mintCartVersion: null,
  submitted: false,
  unclear: false,
  stale: null,
  total: null,
  error: null,
}

export type CheckoutAction =
  | { type: 'SUBMIT_START'; cartVersion?: string | number }
  | { type: 'AWAIT_PAYMENT'; orderId: string; clientSecret: string }
  | { type: 'SETTLING'; orderId: string; submitted?: boolean; unclear?: boolean; mintCartVersion?: string | number }
  | { type: 'STALE'; stale: StaleSplit }
  | { type: 'TOTAL_CHANGED'; total: bigint }
  | { type: 'CART_CHANGED' }
  | { type: 'CONFIRMING' }
  /** The PSP says that nobody paid, so the form works again. */
  | { type: 'NOT_PAID'; orderId: string }
  | { type: 'PAID' }
  | { type: 'UNFULFILLABLE' }
  /** With an `orderId` it comes from the form, and says nothing about another order or one that was paid. */
  | { type: 'FAILED'; error: CheckoutWireError | PaymentConfirmError | null; orderId?: string; unclear?: boolean }
  | { type: 'SETTLE_TIMEOUT' }
  | { type: 'RESET' }

const SETTLING_PREDECESSORS: ReadonlySet<CheckoutPhase> = new Set([
  'starting',
  'awaiting_payment',
  'confirming',
  'idle',
  'settle_timeout',
  'failed',
  'total_changed',
])

/** Active attempt phases only — FAILED must not overwrite cart_changed / stale / paid / etc. */
const FAILED_PREDECESSORS: ReadonlySet<CheckoutPhase> = new Set([
  'starting',
  'awaiting_payment',
  'confirming',
  'settling',
])

/** AWAIT_PAYMENT only from an in-flight submit resolve (starting) or poll resurface (settling). */
export const AWAIT_PAYMENT_PREDECESSORS: ReadonlySet<CheckoutPhase> = new Set(['starting', 'settling'])

export function checkoutReducer(state: CheckoutState, action: CheckoutAction): CheckoutState {
  switch (action.type) {
    case 'SUBMIT_START':
      return {
        ...state,
        phase: 'starting',
        orderId: null,
        clientSecret: null,
        mintCartVersion: action.cartVersion ?? null,
        submitted: false,
        unclear: false,
        error: null,
        stale: null,
        total: null,
      }
    case 'AWAIT_PAYMENT':
      if (!AWAIT_PAYMENT_PREDECESSORS.has(state.phase)) return state
      return { ...state, phase: 'awaiting_payment', orderId: action.orderId, clientSecret: action.clientSecret }
    case 'SETTLING':
      if (!SETTLING_PREDECESSORS.has(state.phase)) return state
      return {
        ...state,
        phase: 'settling',
        orderId: action.orderId,
        clientSecret: null,
        total: null,
        submitted: action.submitted ?? state.submitted,
        unclear: action.unclear ?? state.unclear,
        mintCartVersion: action.mintCartVersion ?? state.mintCartVersion,
      }
    case 'STALE':
      return { ...state, phase: 'stale', stale: action.stale, clientSecret: null, orderId: null }
    case 'TOTAL_CHANGED':
      return { ...state, phase: 'total_changed', total: action.total, clientSecret: null, orderId: null }
    case 'CART_CHANGED':
      return { ...initialState, phase: 'cart_changed' }
    case 'CONFIRMING':
      if (!state.clientSecret || (state.phase !== 'awaiting_payment' && state.phase !== 'failed')) return state
      return { ...state, phase: 'confirming', unclear: true, error: null }
    case 'NOT_PAID':
      if (state.phase !== 'confirming' || state.orderId !== action.orderId) return state
      return { ...state, phase: 'awaiting_payment', unclear: false }
    case 'PAID':
      return { ...state, phase: 'paid', clientSecret: null, submitted: false, unclear: false }
    case 'UNFULFILLABLE':
      return { ...state, phase: 'unfulfillable', clientSecret: null, submitted: false, unclear: false }
    case 'FAILED':
      if (!FAILED_PREDECESSORS.has(state.phase)) return state
      if (action.orderId && (state.submitted || state.orderId !== action.orderId)) return state
      return { ...state, phase: 'failed', error: action.error, submitted: false, unclear: action.unclear ?? false }
    case 'SETTLE_TIMEOUT':
      return { ...state, phase: 'settle_timeout' }
    case 'RESET':
      return initialState
    default:
      return state
  }
}

/** What the two hooks read off context. submit/reset live in useCheckout; the provider owns the poll. */
export type CheckoutContextValue = {
  state: CheckoutState
  client: CheckoutClient
  cartId: string
  makeIdempotencyKey?: () => string
  dispatch: React.Dispatch<CheckoutAction>
  /** Imperative submit owned by the provider's stable callback (idempotency + start + branch). */
  submit: (input: Omit<CheckoutStartInput, 'idempotencyKey'>) => Promise<void>
  /** Forgets the order and starts over. Does nothing while a payment is on its way or unclear: a second order could be paid, too. */
  reset: () => void
  /**
   * `reset` for an order whose payment is on its way. Only for a payment that you know has failed, for example a bank debit that
   * your server didn't mark: otherwise the buyer can pay twice.
   */
  resetFailedPayment: () => void
  /** Reset-free re-poll from settle_timeout when a persisted orderId exists (§6). */
  retry: () => void
}

export const CheckoutContext = createContext<CheckoutContextValue | null>(null)