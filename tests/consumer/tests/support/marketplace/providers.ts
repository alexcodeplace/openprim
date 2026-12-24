import { eq, sql } from 'drizzle-orm'
import type { ChargeRequest, PaymentProvider, RefundRequest } from '@openprim/billing'
import type { PayoutProvider, PayoutRequest } from '@openprim/billing/payouts'
import type { InvoiceError, InvoiceDocumentResult, DocumentSpec } from '@openprim/invoicing'
import type { InvoiceIssuerKeyring, InvoiceIssuerVerifier } from '@openprim/invoicing/issuers'
import type { InvoiceDocumentRuntime } from '@openprim/invoicing/documents'
import type { OrderPaymentEvidence, OrderRefundEvidence, OrderRefundDispatch } from '@openprim/commerce-orders/finance'
import { chargeReceipt, refundReceipt, invoiceAccount, invoiceReceipt, payoutReceipt } from './schema.js'
import { databaseTime, type BlueprintDb } from './source.js'

function stored(value: unknown): string { return JSON.stringify(value, (_key, part: unknown) => typeof part === 'bigint' ? part.toString() : part) }
async function outsideTransaction(db: BlueprintDb): Promise<void> {
  const [row] = await db.select({ count: sql<number>`(SELECT count(*)::integer FROM pg_stat_activity
    WHERE datname=current_database() AND state='idle in transaction' AND pid<>pg_backend_pid())` }).from(sql`(SELECT 1) AS connection_probe`)
  if (row?.count !== 0) throw new Error('FIXTURE_PROVIDER_CALLED_WITH_OPEN_TRANSACTION')
}
export interface FixtureProviders {
  payment: PaymentProvider
  payouts: PayoutProvider
  verifier: InvoiceIssuerVerifier
  invoices: InvoiceDocumentRuntime
  keyring: InvoiceIssuerKeyring
  controls: { failInvoice: boolean; hideInvoiceReceipt: boolean; invoiceReads: number; chargeCalls: number; refundCalls: number; payoutCalls: number; invoiceCalls: number }
  paymentEvidence(chargeKey: string): Promise<OrderPaymentEvidence>
  refundEvidence(dispatch: OrderRefundDispatch): Promise<OrderRefundEvidence>
}
/** These are independently persisted provider facts, not production provider acceptance. */
export function createProviders(db: BlueprintDb): FixtureProviders {
  const controls = { failInvoice: false, hideInvoiceReceipt: false, invoiceReads: 0, chargeCalls: 0, refundCalls: 0, payoutCalls: 0, invoiceCalls: 0 }
  const keyring: InvoiceIssuerKeyring = { activeKeyId: 'fixture-v1', keys: {
    'fixture-v1': btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))),
  } }
  async function invoiceIdentity(credentials: unknown): Promise<string> {
    if (!credentials || typeof credentials !== 'object' || !('key' in credentials) || typeof credentials.key !== 'string') throw new Error('FIXTURE_CREDENTIAL_REFUSED')
    const [row] = await db.select().from(invoiceAccount).where(eq(invoiceAccount.key, credentials.key)).limit(1)
    if (!row) throw new Error('FIXTURE_CREDENTIAL_REFUSED')
    return row.key
  }
  const payment: PaymentProvider = {
    provider: 'fixture', emitsInvoiceOnCharge: false,
    async charge(request: ChargeRequest) {
      await outsideTransaction(db); controls.chargeCalls++
      await db.insert(chargeReceipt).values({ key: request.chargeKey, ref: `charge_${crypto.randomUUID()}`,
        amount: request.amount, currency: request.currency, settledAt: await databaseTime(db) }).onConflictDoNothing()
      const [row] = await db.select().from(chargeReceipt).where(eq(chargeReceipt.key, request.chargeKey)).limit(1)
      if (!row || row.amount !== request.amount || row.currency !== request.currency) throw new Error('FIXTURE_CHARGE_CONFLICT')
      return { kind: 'settled', chargeKey: row.key, providerRef: row.ref, amount: row.amount, currency: row.currency }
    },
    async refund(request: RefundRequest) {
      await outsideTransaction(db); controls.refundCalls++
      const [charge] = await db.select().from(chargeReceipt).where(eq(chargeReceipt.key, request.chargeKey)).limit(1)
      if (!charge || charge.ref !== request.providerChargeId || charge.currency !== request.currency || request.amount > charge.amount) throw new Error('FIXTURE_REFUND_CONFLICT')
      await db.insert(refundReceipt).values({ key: request.refundKey, chargeKey: request.chargeKey,
        ref: `refund_${crypto.randomUUID()}`, amount: request.amount, currency: charge.currency }).onConflictDoNothing()
      const [row] = await db.select().from(refundReceipt).where(eq(refundReceipt.key, request.refundKey)).limit(1)
      if (!row || row.chargeKey !== request.chargeKey || row.amount !== request.amount) throw new Error('FIXTURE_REFUND_CONFLICT')
      return { kind: 'refunded', refundKey: row.key, chargeKey: row.chargeKey, providerRef: row.ref, amount: row.amount, currency: row.currency }
    },
    async reconcileRefund(request) {
      await outsideTransaction(db)
      const [row] = await db.select({ refund: refundReceipt, charge: chargeReceipt }).from(refundReceipt)
        .innerJoin(chargeReceipt, eq(chargeReceipt.key, refundReceipt.chargeKey)).where(eq(refundReceipt.key, request.refundKey)).limit(1)
      if (!row) return { kind: 'pending_or_unknown' }
      if (row.charge.ref !== request.providerChargeId || row.refund.amount !== request.amountMinor || row.refund.currency !== request.currency) throw new Error('FIXTURE_REFUND_CONFLICT')
      return { kind: 'confirmed', providerRefundId: row.refund.ref, amountMinor: row.refund.amount, currency: row.refund.currency }
    },
    async parseWebhook() { throw new Error('FIXTURE_WEBHOOK_NOT_EXPOSED') },
  }
  const payoutTuple = (input: PayoutRequest) => stored([input.payoutId, input.amountMinor, input.currency, input.recipient.kind, input.recipient.id])
  const payouts: PayoutProvider = {
    provider: 'fixture',
    async submitPayout(request) {
      await outsideTransaction(db); controls.payoutCalls++
      const original = payoutTuple(request)
      await db.insert(payoutReceipt).values({ payoutId: request.payoutId, original, providerRef: `transfer_${crypto.randomUUID()}`, paid: false }).onConflictDoNothing()
      const [row] = await db.select().from(payoutReceipt).where(eq(payoutReceipt.payoutId, request.payoutId)).limit(1)
      if (!row || row.original !== original) throw new Error('FIXTURE_PAYOUT_CONFLICT')
      return { status: 'unknown', providerRef: row.providerRef, code: 'PAYOUT_SUBMISSION_UNCERTAIN' }
    },
    async readPayout(request, providerRef) {
      await outsideTransaction(db)
      const [row] = await db.select().from(payoutReceipt).where(eq(payoutReceipt.payoutId, request.payoutId)).limit(1)
      if (!row || row.providerRef !== providerRef || row.original !== payoutTuple(request)) throw new Error('FIXTURE_PAYOUT_CONFLICT')
      return row.paid ? { status: 'paid', providerRef: row.providerRef }
        : { status: 'unknown', providerRef: row.providerRef, code: 'PAYOUT_SUBMISSION_UNCERTAIN' }
    },
  }
  const verifier: InvoiceIssuerVerifier = {
    provider: 'fixture-invoice',
    async verify(credentials) {
      await outsideTransaction(db)
      const key = await invoiceIdentity(credentials)
      const [row] = await db.select().from(invoiceAccount).where(eq(invoiceAccount.key, key)).limit(1)
      if (!row) throw new Error('FIXTURE_CREDENTIAL_REFUSED')
      return { credentialRef: row.identity }
    },
  }
  const invoices: InvoiceDocumentRuntime = { keyring, provider: {
    name: verifier.provider,
    adapter: { async issue(credentials: unknown, document: DocumentSpec): Promise<InvoiceDocumentResult> {
      await outsideTransaction(db); controls.invoiceCalls++
      const key = await invoiceIdentity(credentials)
      const originalSpec = stored(document), ref = crypto.randomUUID()
      const result: InvoiceDocumentResult = { documentId: ref, documentNumber: `DOC-${ref}`, documentUrl: `https://invoice.example/documents/${ref}` }
      // The source-bound module sends inclusive gross lines. Record what this provider actually received.
      if (document.lineItems.some(line => !['inclusive', 'exempt', 'zero_rated'].includes(line.taxTreatment)
        || !Number.isSafeInteger(line.quantity) || line.quantity <= 0)) throw new Error('FIXTURE_DOCUMENT_UNSUPPORTED')
      const totalMinor = document.lineItems.reduce((sum, line) => sum + line.unitAmountMinor * BigInt(line.quantity), 0n)
      await db.insert(invoiceReceipt).values({ key: document.idempotencyKey, accountKey: key, originalSpec,
        currency: document.currency, documentType: document.docType, totalMinor, result }).onConflictDoNothing()
      const [row] = await db.select().from(invoiceReceipt).where(eq(invoiceReceipt.key, document.idempotencyKey)).limit(1)
      if (!row || row.accountKey !== key || row.originalSpec !== originalSpec) throw new Error('FIXTURE_DOCUMENT_CONFLICT')
      if (controls.failInvoice) throw { code: 'PROVIDER_UNAVAILABLE', issued: 'unknown', message: 'Fixture response lost after issuance' } satisfies InvoiceError
      return row.result
    } },
    reader: { async read(credentials, request) {
      await outsideTransaction(db); controls.invoiceReads++
      const key = await invoiceIdentity(credentials)
      const [row] = await db.select().from(invoiceReceipt).where(eq(invoiceReceipt.key, request.idempotencyKey)).limit(1)
      if (!row || controls.hideInvoiceReceipt) return { status: 'unknown' }
      if (row.accountKey !== key || row.currency !== request.currency || row.documentType !== request.documentType
        || row.totalMinor !== request.totalMinor) throw new Error('FIXTURE_DOCUMENT_CONFLICT')
      return { status: 'found', idempotencyKey: row.key, documentType: request.documentType,
        currency: row.currency, totalMinor: row.totalMinor, result: row.result }
    } },
  } }
  return { payment, payouts, invoices, verifier, keyring, controls,
    async paymentEvidence(key) {
      const [row] = await db.select().from(chargeReceipt).where(eq(chargeReceipt.key, key)).limit(1)
      if (!row) throw new Error('FIXTURE_RECEIPT_NOT_FOUND')
      return { kind: 'provider', provider: payment.provider, providerRef: row.ref, amountMinor: row.amount, currency: row.currency, settledAt: row.settledAt }
    },
    async refundEvidence(dispatch) {
      if (dispatch.externalMinor === 0n) return { kind: 'account' }
      if (dispatch.provider !== payment.provider || !dispatch.providerChargeRef) throw new Error('FIXTURE_REFUND_CONFLICT')
      await payment.refund({ refundKey: dispatch.refundKey, refundId: dispatch.id, chargeKey: dispatch.chargeKey,
        providerChargeId: dispatch.providerChargeRef, amount: dispatch.externalMinor, currency: dispatch.currency })
      const [row] = await db.select().from(refundReceipt).where(eq(refundReceipt.key, dispatch.refundKey)).limit(1)
      if (!row || row.currency !== dispatch.currency || row.amount !== dispatch.externalMinor) throw new Error('FIXTURE_REFUND_CONFLICT')
      return { kind: 'refunded', provider: payment.provider, providerRef: row.ref, amountMinor: row.amount, currency: row.currency }
    },
  }
}
