import type { PaypalCaptureResult } from '@openprim/billing/paypal'
import type { TransactionalDatabase } from '@openprim/db'
import { type PurchaseComposition, type PurchaseDbSchema, type PurchaseView, recordPurchaseOutcome } from '../purchase.js'

/**
 * Saves what `captureOrder` returned for a purchase that is paid with PayPal. Pass `null` after an error that `isChargeFailedError`
 * recognizes, or when nobody approved the payment for a day: that cancels the purchase and frees its stock. It can be called by the
 * return page, the webhook and a timer at once. `report` gets what a person should look at; by default it goes to `console.error`.
 */
export function recordPaypalPurchase<S extends PurchaseDbSchema>(
  { db, purchaseDeps, report = console.error }: {
    db: TransactionalDatabase<S>
    /** What `preparePurchase` gets. */
    purchaseDeps: PurchaseComposition<S>
    report?: (message: string) => void
  },
  purchaseId: string,
  result: PaypalCaptureResult | null,
): Promise<PurchaseView> {
  return db.transaction(async (tx) => {
    // This locks the purchase. One that is paid or cancelled already comes back as it is.
    const purchase = await recordPurchaseOutcome(tx, purchaseDeps, purchaseId, { kind: 'unknown' })
    if (purchase.state === 'cancelled' && result?.kind === 'settled') {
      report(`Look at purchase ${purchaseId}: PayPal took money for it after it was cancelled. Refund it at PayPal`)
    }
    if (purchase.state !== 'unknown') return purchase
    if (result?.kind === 'settled') {
      const paid = await recordPurchaseOutcome(tx, purchaseDeps, purchaseId, { kind: 'paid', evidence: {
        kind: 'provider', provider: 'paypal', providerRef: result.providerRef,
        amountMinor: BigInt(result.amount), currency: result.currency, settledAt: new Date(),
      } })
      if (result.refundedAmount) {
        report(`Look at purchase ${purchaseId}: it's booked in full, but PayPal had sent back ${result.refundedAmount} of ${result.amount} ${result.currency} (in minor units)`)
      }
      return paid
    }
    // PayPal is still checking, or the buyer hasn't approved yet.
    if (result && result.kind !== 'refunded') return purchase
    return recordPurchaseOutcome(tx, purchaseDeps, purchaseId, { kind: 'cancelled', source: 'provider', provider: 'paypal', code: result?.kind ?? 'failed' })
  })
}
