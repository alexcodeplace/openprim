import { and, eq } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import { confirmRefund, idempotencyKey } from '@openprim/billing'
import { dbLedger } from '@openprim/ledger'
import { restoreAccountFunds } from '@openprim/ledger/accounts'
import { refundIntent } from '../schema.js'
import { settleRefundIntentInTx } from '../returns/execute-refund.js'
import type { OrderFinanceSchema } from './schema.js'
import type { OrderFinanceRefund, OrderRefundEvidence } from './types.js'
import { OrderFinanceError, safely } from './errors.js'
import { internalAccountRefundRef } from './keys.js'
import { accountFunding } from './payment.js'
import { verifyCashJournal } from './accounts.js'
import { financeView, integrity, refundContext, refundView, type FinanceRow, type RefundRow } from './rows.js'
import { updateRefund } from './refund-state.js'
import { applyRefundItems, prepareRefundItems } from './refund-items.js'
import * as validate from './validate.js'

function verifiedSuccess(refund: RefundRow, evidence: OrderRefundEvidence): string | null {
  if (refund.externalMinor === 0n) {
    if (evidence.kind !== 'account') throw new OrderFinanceError('ORDER_FINANCE_CONFLICT')
    return null
  }
  if (evidence.kind !== 'refunded' || evidence.provider !== refund.provider || evidence.amountMinor !== refund.externalMinor
    || evidence.currency !== refund.currency) throw new OrderFinanceError('ORDER_FINANCE_CONFLICT')
  return evidence.providerRef
}
/** Every key the money of this refund may be booked under: its own, and the ones Stripe's webhook gives it. */
function bookingKeys(refundKey: string, finance: FinanceRow, providerRef: string | null): string[] {
  if (providerRef === null) return [refundKey]
  return [refundKey, ...[finance.chargeKey, finance.providerRef].flatMap(charge => charge === null ? [] : [idempotencyKey(['refund', charge, providerRef])])]
}
/** Apply only verified outcomes, never a guessed network failure; preserve original claim and instrument limits. */
export async function recordOrderRefundOutcome<S extends OrderFinanceSchema>(tx: PostgresTransaction<S>, refundIdValue: string, evidenceValue: OrderRefundEvidence): Promise<OrderFinanceRefund> {
  getTransactionIdentity(tx)
  const refundId = validate.uuid(refundIdValue, 'refundId'), evidence = validate.refundEvidence(evidenceValue)
  return safely(() => tx.transaction(async scoped => {
    const { purchase, finance, refund, intent } = await refundContext(scoped, refundId)
    const snapshot = await refundView(scoped, refund)
    await financeView(scoped, finance)
    if (refund.state === 'ready') throw new OrderFinanceError('ORDER_FINANCE_INVALID_STATE')
    if (evidence.kind === 'pending' || evidence.kind === 'unknown') {
      if (refund.state === 'executed' || refund.state === 'failed') return snapshot
      return refundView(scoped, await updateRefund(scoped, refund, { state: evidence.kind }))
    }
    if (evidence.kind === 'definite_failure') {
      if (refund.externalMinor === 0n || evidence.provider !== refund.provider || refund.state === 'executed') throw new OrderFinanceError('ORDER_FINANCE_CONFLICT')
      if (refund.state === 'failed') {
        if (refund.errorCode !== evidence.code) throw new OrderFinanceError('ORDER_FINANCE_CONFLICT')
        return snapshot
      }
      const [failed] = await scoped.update(refundIntent).set({ status: 'failed' })
        .where(and(eq(refundIntent.id, refund.id), eq(refundIntent.orderId, refund.orderId), eq(refundIntent.status, 'pending'), eq(refundIntent.financeManaged, true)))
        .returning({ id: refundIntent.id, status: refundIntent.status })
      integrity(failed?.id === refund.id && failed.status === 'failed')
      return refundView(scoped, await updateRefund(scoped, refund, { state: 'failed', errorCode: evidence.code }))
    }
    const providerRef = verifiedSuccess(refund, evidence)
    if (refund.state === 'failed') throw new OrderFinanceError('ORDER_FINANCE_CONFLICT')
    if (refund.state === 'executed') {
      if (providerRef !== refund.providerRef) throw new OrderFinanceError('ORDER_FINANCE_CONFLICT')
      if (refund.externalMinor > 0n) await verifyCashJournal(scoped, bookingKeys(intent.refundKey, finance, providerRef), -refund.externalMinor, finance.currency)
      return snapshot
    }
    const prepared = await prepareRefundItems(scoped, refund)
    if (refund.creditMinor > 0n) {
      const funding = accountFunding(finance)
      integrity(funding !== null && purchase.buyerUserId === funding.ownerRef)
      await restoreAccountFunds(scoped, { ...funding, operationId: intent.refundKey,
        amountMinor: refund.creditMinor, currency: refund.currency })
    }
    if (refund.externalMinor > 0n) {
      integrity(refund.externalMinor <= validate.MAX_CASH && providerRef !== null)
      await confirmRefund(intent.refundKey, { chargeKey: finance.chargeKey, amount: refund.externalMinor, currency: finance.currency, providerRef,
        ...(finance.providerRef === null ? {} : { providerChargeId: finance.providerRef }) },
        { ledger: dbLedger(scoped) })
      await verifyCashJournal(scoped, bookingKeys(intent.refundKey, finance, providerRef), -refund.externalMinor, finance.currency)
    }
    await applyRefundItems(scoped, refund.orderId, prepared)
    const receipt = providerRef ?? internalAccountRefundRef(refund.id)
    const settled = await settleRefundIntentInTx(scoped, refund.id, refund.orderId, receipt)
    integrity(settled)
    const [recorded] = await scoped.select().from(refundIntent).where(and(eq(refundIntent.id, refund.id), eq(refundIntent.orderId, refund.orderId)))
    integrity(recorded?.status === 'executed' && recorded.providerRef === receipt && recorded.amount === refund.amountMinor && recorded.financeManaged)
    const executed = await updateRefund(scoped, refund, { state: 'executed', providerRef })
    await financeView(scoped, finance)
    return refundView(scoped, executed)
  }))
}
