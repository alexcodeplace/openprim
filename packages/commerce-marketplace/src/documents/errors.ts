import { isPromotionError } from '@openprim/commerce-promotions'
import { isTransactionCapabilityError } from '@openprim/db'
import { isInvoiceIssuerError } from '@openprim/invoicing/issuers'
import { isInvoiceDocumentError } from '@openprim/invoicing/documents'
import { isPurchaseError } from '../purchase.js'
import { isOrderFinanceError } from '@openprim/commerce-orders/finance'
import { isVendorSettlementError } from '../settlement/errors.js'

const statuses = {
  MARKETPLACE_DOCUMENT_INVALID_INPUT: 422, MARKETPLACE_DOCUMENT_NOT_FOUND: 404,
  MARKETPLACE_DOCUMENT_FORBIDDEN: 403, MARKETPLACE_DOCUMENT_CONFLICT: 409,
  MARKETPLACE_DOCUMENT_UNCONFIGURED: 409, MARKETPLACE_DOCUMENT_NOT_PAID: 409,
  MARKETPLACE_DOCUMENT_UNREPRESENTABLE: 422, MARKETPLACE_DOCUMENT_INTEGRITY: 500,
} as const
export type MarketplaceDocumentErrorCode = keyof typeof statuses
export class MarketplaceDocumentError extends Error {
  get publicError() { return { code: this.code, status: this.httpStatus } }
  override readonly name = 'MarketplaceDocumentError'
  readonly httpStatus: number
  constructor(readonly code: MarketplaceDocumentErrorCode, readonly field?: string, message: string = code) {
    super(message); this.httpStatus = statuses[code]
  }
}
export function isMarketplaceDocumentError(error: unknown): error is MarketplaceDocumentError {
  if (!error || typeof error !== 'object') return false
  const value = error as Record<string, unknown>
  return value.name === 'MarketplaceDocumentError' && typeof value.code === 'string' && Object.hasOwn(statuses, value.code)
    && value.httpStatus === statuses[value.code as MarketplaceDocumentErrorCode] && typeof value.message === 'string'
}
/** The code is the same for everything that is missing. `field` and the message say what it is, and who has to do something. */
export const unconfigured = (field: 'policy' | 'issuer' | 'buyerParty' | 'purchase' | 'saleDocument', message: string) =>
  new MarketplaceDocumentError('MARKETPLACE_DOCUMENT_UNCONFIGURED', field, message)
export function invalid(field: string): never { throw new MarketplaceDocumentError('MARKETPLACE_DOCUMENT_INVALID_INPUT', field) }
export function integrity(condition: boolean): asserts condition { if (!condition) throw new MarketplaceDocumentError('MARKETPLACE_DOCUMENT_INTEGRITY') }
export async function safely<T>(work: () => Promise<T>): Promise<T> {
  try { return await work() }
  catch (error) {
    if (isMarketplaceDocumentError(error) || isTransactionCapabilityError(error) || isInvoiceIssuerError(error)
      || isInvoiceDocumentError(error) || isPurchaseError(error) || isOrderFinanceError(error) || isVendorSettlementError(error)
      || isPromotionError(error)) throw error
    throw new MarketplaceDocumentError('MARKETPLACE_DOCUMENT_INTEGRITY')
  }
}
export function copied<T>(work: () => T): T {
  try { return work() }
  catch (error) {
    if (isVendorSettlementError(error) && error.code === 'SELLER_INVALID_INPUT') invalid(error.field ?? 'input')
    throw error
  }
}
export function stored<T>(work: () => T): T {
  try { return work() } catch { throw new MarketplaceDocumentError('MARKETPLACE_DOCUMENT_INTEGRITY') }
}
