/** `message` is for the person in front of it. What the server or the connection said is never in it. */
const TEXTS = {
  PURCHASE_BINDING_PROVIDER_MISSING: 'usePurchase needs a <PurchaseProvider> around it.',
  PURCHASE_BINDING_INVALID_WIRE: "This doesn't look right. Please check what you entered, or try again later.",
  PURCHASE_BINDING_TRANSPORT: "That didn't work. Please check how it stands before you try again.",
  PURCHASE_BINDING_BUSY: 'The last step is still running. Please wait a moment.',
  PURCHASE_BINDING_INVALID_STATE: "This isn't possible right now. Please check how it stands first.",
}
export type PurchaseBindingErrorCode = keyof typeof TEXTS
export class PurchaseBindingError extends Error {
  override readonly name = 'PurchaseBindingError'
  constructor(readonly code: PurchaseBindingErrorCode) { super(TEXTS[code]) }
}
export function isPurchaseBindingError(value: unknown): value is PurchaseBindingError {
  if (!value || typeof value !== 'object') return false
  const error = value as Record<string, unknown>
  return error.name === 'PurchaseBindingError' && typeof error.code === 'string'
    && Object.hasOwn(TEXTS, error.code) && error.message === TEXTS[error.code as PurchaseBindingErrorCode]
}
export function invalid(): never { throw new PurchaseBindingError('PURCHASE_BINDING_INVALID_WIRE') }
export function safeError(error: unknown): PurchaseBindingError {
  return isPurchaseBindingError(error) ? new PurchaseBindingError(error.code) : new PurchaseBindingError('PURCHASE_BINDING_TRANSPORT')
}
