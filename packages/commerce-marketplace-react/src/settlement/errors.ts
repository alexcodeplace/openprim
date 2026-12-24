/** `message` is for the person in front of it. What the server or the connection said is never in it. */
const TEXTS = {
  SELLER_BINDING_PROVIDER_MISSING: 'useSellerSettlement needs a <SellerSettlementProvider> around it.',
  SELLER_BINDING_INVALID_WIRE: "This doesn't look right. Please check what you entered, or try again later.",
  SELLER_BINDING_TRANSPORT: "That didn't work. Please check how it stands before you try again.",
  SELLER_BINDING_BUSY: 'The last step is still running. Please wait a moment.',
  SELLER_BINDING_REFRESH_REQUIRED: 'Please check how it stands first.',
}
export type SellerBindingErrorCode = keyof typeof TEXTS
export class SellerBindingError extends Error {
  override readonly name = 'SellerBindingError'
  constructor(readonly code: SellerBindingErrorCode) { super(TEXTS[code]) }
}
export function isSellerBindingError(value: unknown): value is SellerBindingError {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return row.name === 'SellerBindingError' && typeof row.code === 'string' && Object.hasOwn(TEXTS, row.code)
    && row.message === TEXTS[row.code as SellerBindingErrorCode]
}
export function invalid(): never { throw new SellerBindingError('SELLER_BINDING_INVALID_WIRE') }
export function safeError(value: unknown): SellerBindingError {
  return isSellerBindingError(value) ? new SellerBindingError(value.code) : new SellerBindingError('SELLER_BINDING_TRANSPORT')
}
