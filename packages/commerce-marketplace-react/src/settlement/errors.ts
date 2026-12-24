/** `message` is for the person in front of it. What the server or the connection said is never in it. */
const TEXTS = {
  SELLER_BINDING_PROVIDER_MISSING: 'useVendorSettlement needs a <VendorSettlementProvider> around it.',
  SELLER_BINDING_INVALID_WIRE: "This doesn't look right. Please check what you entered, or try again later.",
  SELLER_BINDING_TRANSPORT: "That didn't work. Please check how it stands before you try again.",
  SELLER_BINDING_BUSY: 'The last step is still running. Please wait a moment.',
  SELLER_BINDING_REFRESH_REQUIRED: 'Please check how it stands first.',
}
export type VendorBindingErrorCode = keyof typeof TEXTS
export class VendorBindingError extends Error {
  override readonly name = 'VendorBindingError'
  constructor(readonly code: VendorBindingErrorCode) { super(TEXTS[code]) }
}
export function isVendorBindingError(value: unknown): value is VendorBindingError {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return row.name === 'VendorBindingError' && typeof row.code === 'string' && Object.hasOwn(TEXTS, row.code)
    && row.message === TEXTS[row.code as VendorBindingErrorCode]
}
export function invalid(): never { throw new VendorBindingError('SELLER_BINDING_INVALID_WIRE') }
export function safeError(value: unknown): VendorBindingError {
  return isVendorBindingError(value) ? new VendorBindingError(value.code) : new VendorBindingError('SELLER_BINDING_TRANSPORT')
}
