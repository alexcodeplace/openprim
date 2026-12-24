import { sql } from 'drizzle-orm'
import type { PostgresTransaction } from '@openprim/db'
import { PayoutError } from '@openprim/billing/payouts'
import type { ReviewedPayout } from '@openprim/affiliate/payouts'
import type { MarketplaceSettlementSchema } from './schema.js'
import { loadSellerPayout, payoutView, type SellerPayoutRow } from './payout-rows.js'
import { vendorById } from './rows.js'

function changed(): never { throw new PayoutError('PAYOUT_FUNDS_CHANGED') }
function match(row: SellerPayoutRow, payout: ReviewedPayout): boolean {
  return payout.funding.kind === 'account' && payout.funding.accountId === row.accountId && payout.funding.ownerRef === row.ownerUserId
    && payout.amountMinor === row.amountMinor && payout.currency === row.currency && payout.payoutId === row.payoutId
}
/**
 * Read-only source checks under the existing account lock; no upstream row locks are acquired here. More can be taken back from the
 * seller than the order has refunded, after a refund that failed at the bank, but never less.
 */
export async function sellerSourcePreflight<S extends MarketplaceSettlementSchema>(tx: PostgresTransaction<S>, original: SellerPayoutRow, payout: ReviewedPayout): Promise<void> {
  const row = await loadSellerPayout(tx, original.payoutId, original.vendorId)
  if (!row || row.requestHash !== original.requestHash || !match(row, payout)) changed()
  const seller = await vendorById(tx, row.vendorId)
  if (!seller || seller.ownerUserId !== row.ownerUserId || seller.status !== 'approved') changed()
  const owned = await payoutView(tx, row)
  if (owned.provider !== payout.provider || owned.recipient.kind !== payout.recipient.kind || owned.recipient.id !== payout.recipient.id) changed()
  const raw: unknown = await tx.execute(sql`SELECT (
    EXISTS (
      SELECT 1 FROM seller_earning e
      LEFT JOIN purchase_session p ON p.id=e.purchase_id
      LEFT JOIN "order" o ON o.id=e.order_id
      LEFT JOIN order_finance f ON f.order_id=e.order_id
      LEFT JOIN ledger_account_credit c ON c.id=e.credit_id AND c.account_id=e.account_id
      LEFT JOIN ledger_entries j ON j.id=e.credit_id
      LEFT JOIN ledger_entry_vesting v ON v.entry_id=e.credit_id
      LEFT JOIN seller_term_rule t ON t.terms_id=e.settlement_policy_ref AND t.currency=e.currency
      WHERE e.account_id=${row.accountId}::uuid AND (
        e.vendor_id<>${row.vendorId}::uuid OR e.owner_user_id<>${row.ownerUserId}::uuid OR e.currency<>${row.currency}
        OR p.id IS NULL OR p.state<>'paid' OR p.order_id<>e.order_id OR p.buyer_user_id<>e.buyer_user_id
        OR p.currency<>e.currency OR p.paid_at IS DISTINCT FROM e.paid_at
        OR o.id IS NULL OR NOT o.finance_managed OR o.buyer_user_id IS DISTINCT FROM e.buyer_user_id
        OR o.currency<>e.currency OR o.charge_ref IS DISTINCT FROM e.payment_ref
        OR o.status NOT IN ('paid','fulfilled','completed','unfulfillable','partially_refunded','refunded')
        OR f.order_id IS NULL OR f.status<>'paid' OR f.currency<>e.currency OR f.paid_at IS DISTINCT FROM e.paid_at
        OR (f.external_minor>0 AND f.provider_ref IS DISTINCT FROM e.payment_ref)
        OR t.terms_id IS NULL OR e.mature_at IS DISTINCT FROM (e.paid_at + t.hold_seconds * interval '1 second')
        OR e.original_minor IS DISTINCT FROM (SELECT coalesce(sum(i.vendor_share_minor),0) FROM order_finance_item i WHERE i.order_id=e.order_id AND i.vendor_id=e.vendor_id::text)
        OR e.reversed_minor < (SELECT coalesce(sum(i.refunded_vendor_minor),0) FROM order_finance_item i WHERE i.order_id=e.order_id AND i.vendor_id=e.vendor_id::text)
        OR NOT EXISTS (SELECT 1 FROM purchase_line l WHERE l.purchase_id=e.purchase_id AND l.vendor_id=e.vendor_id)
        OR EXISTS (SELECT 1 FROM purchase_line l WHERE l.purchase_id=e.purchase_id AND l.vendor_id=e.vendor_id
          AND (l.vendor_owner_user_id<>e.owner_user_id OR l.settlement_policy_ref IS DISTINCT FROM e.settlement_policy_ref))
        OR NOT EXISTS (SELECT 1 FROM seller_earning_item s WHERE s.earning_id=e.id)
        OR EXISTS (SELECT 1 FROM seller_earning_item s LEFT JOIN order_finance_item i ON i.order_id=e.order_id AND i.item_id=s.item_id
          WHERE s.earning_id=e.id AND (i.item_id IS NULL OR i.vendor_id IS DISTINCT FROM e.vendor_id::text
            OR s.amount_minor<>i.vendor_share_minor OR s.refunded_minor<i.refunded_vendor_minor))
        OR EXISTS (SELECT 1 FROM order_finance_item i WHERE i.order_id=e.order_id AND i.vendor_id=e.vendor_id::text
          AND NOT EXISTS (SELECT 1 FROM seller_earning_item s WHERE s.earning_id=e.id AND s.item_id=i.item_id))
        OR (e.original_minor=0 AND e.credit_id IS NOT NULL)
        OR (e.original_minor>0 AND (c.id IS NULL OR c.amount_minor<>e.original_minor OR c.reversed_minor<>e.reversed_minor
          OR c.source_type<>'seller_purchase' OR c.source_id<>e.id::text OR c.mature_at IS DISTINCT FROM e.mature_at
          OR c.original_withdrawable_at IS NOT NULL OR j.id IS NULL OR j.currency<>e.currency OR j.delta<>e.original_minor
          OR v.entry_id IS NULL OR v.mature_at IS DISTINCT FROM e.mature_at OR v.withdrawable_at IS DISTINCT FROM e.withdrawable_at))
      )
    ) OR EXISTS (
      SELECT 1 FROM ledger_account_credit c WHERE c.account_id=${row.accountId}::uuid
        AND NOT EXISTS (SELECT 1 FROM seller_earning e WHERE e.account_id=c.account_id AND e.credit_id=c.id
          AND e.vendor_id=${row.vendorId}::uuid AND e.owner_user_id=${row.ownerUserId}::uuid)
    )
  ) AS invalid`)
  const result: unknown = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? (raw as { rows?: unknown }).rows : undefined
  if (!Array.isArray(result) || result.length !== 1 || !result[0] || typeof result[0] !== 'object'
    || (result[0] as { invalid?: unknown }).invalid !== false) changed()
}
