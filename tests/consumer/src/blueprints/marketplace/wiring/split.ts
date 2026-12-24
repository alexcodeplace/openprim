/**
 * Who gets what from one payment: the seller their part, and the platform its commission and the VAT that it pays on. Both are entries in
 * the ledger, and together they are what the buyer paid.
 *
 * This is for a small marketplace with one seller in each order. `@openprim/commerce-marketplace` does it for several sellers, with
 * shipping, refunds, payouts and invoices: see `purchase-events.ts`.
 */
import type { Ledger } from '@openprim/ledger'

export type MarketplaceSplit = { gross: bigint; sellerNet: bigint; platformTake: bigint }

/** The platform gets what the seller doesn't, so nothing is lost when the commission is rounded. */
export function computeSplit({ net, vat, commissionPercent }: { net: bigint; vat: bigint; commissionPercent: number }): MarketplaceSplit {
  const gross = net + vat
  const sellerNet = net - (net * BigInt(commissionPercent)) / 100n
  return { gross, sellerNet, platformTake: gross - sellerNet }
}

/** Pass `dbLedger(tx)`, so that both entries are saved or none. Each order counts once: false means that it was booked before. */
export async function recordSplit(ledger: Ledger, { orderId, sellerId, split }: { orderId: string; sellerId: string; split: MarketplaceSplit }): Promise<boolean> {
  const { inserted } = await ledger.append({ key: `split:seller:${orderId}`, delta: split.sellerNet, reason: 'seller_payout', ref: { orderId, sellerId } })
  await ledger.append({ key: `split:platform:${orderId}`, delta: split.platformTake, reason: 'platform_take', ref: { orderId } })
  return inserted
}
