import { PaymentElement as StripePaymentElement } from '@stripe/react-stripe-js'
import { useContext, type ReactElement } from 'react'
import { PaymentUiContext } from './context'

/**
 * PSP-neutral card-field mount. Under StripePaymentProvider → renders Stripe <PaymentElement>.
 * Propless v1 — appearance/locale flow through the provider (§2). No className escape hatch
 * (token discipline enforced by openprim-ui-enforcement on the impl).
 * Empty for a buyer who comes back from their bank's page, as long as it isn't clear that they still have to pay.
 */
export function PaymentElement(): ReactElement | null {
  return useContext(PaymentUiContext)?.returned ? null : <StripePaymentElement />
}