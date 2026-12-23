import { createContext } from 'react'
import type { PaymentConfirmError } from './errors'

/** Result of a client-side confirm. Neutral — no PSP type leaks. */
export type PaymentConfirmResult =
  | {
      /**
       * Client-side success ONLY — NOT settlement. The order is fulfilled by the SERVER webhook
       * (billing.ingestWebhook → checkout settlement). Navigate to a server-truth order-status screen;
       * NEVER render fulfillment ('download ready', 'access granted') off this client result — the
       * webhook may lag.
       */
      kind: 'succeeded'
    }
  | {
      /**
       * The buyer is done, but the money isn't there yet: a bank debit can take days, a voucher has to be paid, or the money is
       * reserved until you take it. Your server hears how it ends. Don't ask the buyer to pay again.
       */
      kind: 'processing'
    }
  /** The browser leaves the page, to come back at `returnUrl`. */
  | { kind: 'requires_redirect' }
  | { kind: 'error'; error: PaymentConfirmError }

export interface ConfirmPaymentOptions {
  /** URL the PSP redirects back to for redirect-based methods / 3DS fallback. REQUIRED by every PSP confirm. */
  returnUrl: string
}

/** What a payment can be when the buyer is done with it. */
export type PaymentDone = Extract<PaymentConfirmResult, { kind: 'succeeded' | 'processing' }>

/** The neutral context a PSP provider populates. */
export interface PaymentUiContextValue {
  /** True once the PSP element is mounted + ready to accept input. */
  ready: boolean
  /** Confirm the payment client-side. Neutral result; PSP-specific confirm lives in the provider. */
  confirm: (opts: ConfirmPaymentOptions) => Promise<PaymentConfirmResult>
  /**
   * Asks the PSP what became of a payment that was sent, for example when the buyer left the page meanwhile. `null`: nobody paid, and
   * nobody can without a new `confirm`. Rejects when there is no answer, or when the buyer can still finish the payment elsewhere.
   * Without `check`, only your server can say how such a payment ended.
   */
  check?: () => Promise<PaymentDone | null>
  /**
   * For a buyer who comes back: `checking` while the address says that they were at their bank's page and the PSP hasn't answered yet,
   * then the result if they paid. The form stays away as long as this is set.
   */
  returned?: 'checking' | PaymentDone | null
  /** Set if the PSP element failed to initialise (load/config error). */
  error: import('./errors').PaymentProviderError | null
}

/** null default → hooks throw "outside provider" rather than read a stale value. */
export const PaymentUiContext = createContext<PaymentUiContextValue | null>(null)