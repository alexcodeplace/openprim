import { isTransactionCapabilityError } from '@openprim/db'
import { isAccountError } from '@openprim/ledger/accounts'
import { isRefundExceedsPaidError } from '../errors.js'

const status = {
  ORDER_FINANCE_INVALID_INPUT: 422,
  ORDER_FINANCE_NOT_FOUND: 404,
  ORDER_FINANCE_CONFLICT: 409,
  ORDER_FINANCE_REFUND_EXCEEDS_ITEM: 422,
  ORDER_FINANCE_BUSY: 409,
  ORDER_FINANCE_INVALID_STATE: 409,
  ORDER_FINANCE_INTEGRITY: 500,
} as const
export type OrderFinanceErrorCode = keyof typeof status
export class OrderFinanceError extends Error {
  get publicError() { return { code: this.code, status: this.httpStatus } }
  override readonly name = 'OrderFinanceError'
  readonly httpStatus: number
  constructor(readonly code: OrderFinanceErrorCode, readonly field?: string) {
    super(code)
    this.httpStatus = status[code]
  }
}
export function isOrderFinanceError(error: unknown): error is OrderFinanceError {
  if (!error || typeof error !== 'object') return false
  const value = error as Record<string, unknown>
  return value.name === 'OrderFinanceError' && typeof value.code === 'string' && Object.hasOwn(status, value.code)
    && value.httpStatus === status[value.code as OrderFinanceErrorCode] && typeof value.message === 'string'
}
export function invalid(field: string): never { throw new OrderFinanceError('ORDER_FINANCE_INVALID_INPUT', field) }
export async function safely<T>(work: () => Promise<T>): Promise<T> {
  try { return await work() }
  catch (error) {
    if (isOrderFinanceError(error) || isAccountError(error) || isTransactionCapabilityError(error) || isRefundExceedsPaidError(error)) throw error
    throw new OrderFinanceError('ORDER_FINANCE_INTEGRITY')
  }
}
