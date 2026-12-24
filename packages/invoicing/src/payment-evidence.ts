import type { InvoiceError } from './errors.js'
import type { DocumentSpec } from './types.js'

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/
const MAX_SAFE_MINOR_UNITS = BigInt(Number.MAX_SAFE_INTEGER)

export function validatePaymentEvidence(spec: DocumentSpec): InvoiceError | null {
  const payments = spec.payments ?? []
  const paymentBearing = spec.docType === 'receipt' || spec.docType === 'invoice_receipt'

  if (paymentBearing && payments.length === 0) {
    return paymentError('payments must contain at least one row for receipt and invoice_receipt documents')
  }
  if (!paymentBearing && payments.length > 0) {
    return paymentError(`payments: ${spec.docType} documents must not carry payments`)
  }

  for (const payment of payments) {
    if (payment.amountMinor <= 0n) {
      return paymentError('payments[].amountMinor must be greater than zero')
    }
    try {
      assertSafeMinorUnits(payment.amountMinor, 'payments[].amountMinor')
    } catch (error) {
      return error as InvoiceError
    }
    if (payment.currency !== spec.currency) {
      return paymentError('payments[].currency must equal DocumentSpec.currency')
    }
    if (!ISO_DATE_PATTERN.test(payment.date)) {
      return paymentError('payments[].date must match ISO YYYY-MM-DD')
    }
  }

  if (paymentBearing) {
    const paymentTotal = payments.reduce((sum, payment) => sum + payment.amountMinor, 0n)
    const lineItemTotal = spec.lineItems.reduce(
      (sum, item) => sum + item.unitAmountMinor * BigInt(item.qty),
      0n,
    )
    if (paymentTotal !== lineItemTotal) {
      return {
        code: 'PAYMENT_TOTAL_MISMATCH',
        issued: 'no',
        message: `payments[].amountMinor total ${paymentTotal} does not equal lineItems total ${lineItemTotal}`,
      }
    }
  }

  return null
}

export function assertSafeMinorUnits(
  amountMinor: bigint,
  field = 'Morning document amount',
): void {
  if (amountMinor > MAX_SAFE_MINOR_UNITS || amountMinor < -MAX_SAFE_MINOR_UNITS) {
    throw {
      code: 'PROVIDER_REJECTED',
      issued: 'no',
      message: `${field} exceeds Number.MAX_SAFE_INTEGER minor units`,
    } satisfies InvoiceError
  }
}

function paymentError(message: string): InvoiceError {
  return { code: 'PAYMENT_EVIDENCE_REQUIRED', issued: 'no', message }
}
