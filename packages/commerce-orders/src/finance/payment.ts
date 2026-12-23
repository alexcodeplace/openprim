import { and, eq } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction } from '@openprim/db'
import { confirmSettlement, idempotencyKey, type LedgerSeam } from '@openprim/billing'
import { appendEntry } from '@openprim/ledger'
import { consumeAccountReservation } from '@openprim/ledger/accounts'
import { markPaid } from '../mark-paid.js'
import { orderFinance, type OrderFinanceSchema } from './schema.js'
import type { OrderAccountFunding, OrderFinance, OrderPaymentEvidence } from './types.js'
import { OrderFinanceError, safely } from './errors.js'
import { databaseNow, financeView, integrity, loadFinance, loadOrder, type FinanceRow } from './rows.js'
import { verifyAccountFunding, verifyCashJournal } from './accounts.js'
import { internalAccountPaymentRef } from './keys.js'
import * as validate from './validate.js'

export function accountFunding(row: FinanceRow): OrderAccountFunding | null {
  if (row.creditMinor === 0n) {
    integrity(row.creditAccountId === null && row.creditOwnerRef === null && row.creditReservationId === null)
    return null
  }
  integrity(row.creditMinor > 0n && row.creditAccountId !== null && row.creditOwnerRef !== null && row.creditReservationId !== null)
  return { accountId: row.creditAccountId, ownerRef: row.creditOwnerRef, reservationId: row.creditReservationId, amountMinor: row.creditMinor }
}
/** Keeps billing and ledger on the same transaction and preserves the actual append result. */
export function ledgerSeam<S extends OrderFinanceSchema>(tx: PostgresTransaction<S>): LedgerSeam {
  const append: LedgerSeam['appendEntry'] = (_database, entry) => appendEntry(tx, entry)
  return { appendEntry: Object.assign(append, { knowsSameAs: appendEntry.knowsSameAs }) }
}

/** Consumes original account principal and confirms actual cash in the same order transaction. */
export async function recordOrderPayment<S extends OrderFinanceSchema>(tx: PostgresTransaction<S>, orderIdValue: string, evidenceValue: OrderPaymentEvidence): Promise<OrderFinance> {
  getTransactionIdentity(tx)
  const orderId = validate.uuid(orderIdValue, 'orderId'), evidence = validate.payment(evidenceValue)
  return safely(() => tx.transaction(async scoped => {
    const purchase = await loadOrder(scoped, orderId, true)
    const finance = await loadFinance(scoped, orderId, true)
    integrity(purchase.financeManaged && purchase.currency === finance.currency && purchase.total === finance.totalMinor)
    if (evidence.currency !== finance.currency || (finance.externalMinor === 0n ? evidence.kind !== 'account'
      : evidence.kind !== 'provider' || evidence.provider !== finance.provider || evidence.amountMinor !== finance.externalMinor)) {
      throw new OrderFinanceError('ORDER_FINANCE_CONFLICT')
    }
    const providerRef = evidence.kind === 'provider' ? evidence.providerRef : null
    const chargeRef = providerRef ?? internalAccountPaymentRef(orderId)
    if (finance.status === 'paid') {
      if (finance.providerRef !== providerRef || (evidence.kind === 'provider' && finance.paidAt?.getTime() !== evidence.settledAt.getTime())) {
        throw new OrderFinanceError('ORDER_FINANCE_CONFLICT')
      }
      integrity(purchase.chargeRef === chargeRef)
      if (finance.externalMinor > 0n) await verifyCashJournal(scoped, idempotencyKey(['charge', finance.chargeKey]), finance.externalMinor, finance.currency)
      return financeView(scoped, finance)
    }
    if (purchase.status !== 'charging') throw new OrderFinanceError('ORDER_FINANCE_INVALID_STATE')
    const funding = accountFunding(finance)
    if (funding) {
      await verifyAccountFunding(scoped, funding, purchase.buyerUserId, finance.currency, false)
      await consumeAccountReservation(scoped, funding, funding.reservationId)
    }
    if (finance.externalMinor > 0n) {
      integrity(finance.externalMinor <= validate.MAX_CASH && providerRef !== null)
      await confirmSettlement(finance.chargeKey, { amount: Number(finance.externalMinor), currency: finance.currency, providerRef },
        { db: scoped, ledger: ledgerSeam(scoped) })
      await verifyCashJournal(scoped, idempotencyKey(['charge', finance.chargeKey]), finance.externalMinor, finance.currency)
    }
    await markPaid(scoped, orderId, chargeRef)
    const paidAt = evidence.kind === 'provider' ? evidence.settledAt : await databaseNow(scoped)
    const [paid] = await scoped.update(orderFinance).set({ status: 'paid', providerRef, paidAt })
      .where(and(eq(orderFinance.orderId, orderId), eq(orderFinance.status, 'unpaid'), eq(orderFinance.requestHash, finance.requestHash))).returning()
    integrity(paid !== undefined && paid.status === 'paid' && paid.providerRef === providerRef && paid.paidAt?.getTime() === paidAt.getTime()
      && paid.currency === finance.currency && paid.externalMinor === finance.externalMinor && paid.creditMinor === finance.creditMinor)
    const marked = await loadOrder(scoped, orderId)
    integrity(marked.status === 'paid' && marked.chargeRef === chargeRef)
    return financeView(scoped, paid)
  }))
}
