const codes = ['PURCHASE_BINDING_PROVIDER_MISSING', 'PURCHASE_BINDING_INVALID_WIRE',
  'PURCHASE_BINDING_TRANSPORT', 'PURCHASE_BINDING_BUSY', 'PURCHASE_BINDING_INVALID_STATE'] as const
export type PurchaseBindingErrorCode = typeof codes[number]
export class PurchaseBindingError extends Error {
  override readonly name = 'PurchaseBindingError'
  constructor(readonly code: PurchaseBindingErrorCode) { super(code) }
}
export function isPurchaseBindingError(value: unknown): value is PurchaseBindingError {
  if (!value || typeof value !== 'object') return false
  const error = value as Record<string, unknown>
  return error.name === 'PurchaseBindingError' && typeof error.code === 'string'
    && codes.some(code => code === error.code) && error.message === error.code
}
export function invalid(): never { throw new PurchaseBindingError('PURCHASE_BINDING_INVALID_WIRE') }
export function safeError(error: unknown): PurchaseBindingError {
  return isPurchaseBindingError(error) ? new PurchaseBindingError(error.code) : new PurchaseBindingError('PURCHASE_BINDING_TRANSPORT')
}
