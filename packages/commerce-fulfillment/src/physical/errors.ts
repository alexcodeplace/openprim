const statuses = {
  SHIPMENT_INVALID_INPUT: 422,
  SHIPMENT_NOT_FOUND: 404,
  SHIPMENT_FORBIDDEN: 403,
  SHIPMENT_NOT_PAID: 409,
  SHIPMENT_CONFLICT: 409,
  SHIPMENT_INVALID_STATE: 409,
  SHIPMENT_INTEGRITY: 500,
  PICKUP_PROOF_INVALID: 403,
} as const
export type ManualShipmentErrorCode = keyof typeof statuses
export class ManualShipmentError extends Error {
  get publicError() { return { code: this.code, status: this.httpStatus } }
  override readonly name = 'ManualShipmentError'
  readonly httpStatus: number
  constructor(readonly code: ManualShipmentErrorCode, readonly field?: string) {
    super(field ? `${code}: ${field}` : code)
    this.httpStatus = statuses[code]
  }
}
export function isManualShipmentError(error: unknown): error is ManualShipmentError {
  if (!error || typeof error !== 'object') return false
  const candidate = error as Partial<ManualShipmentError>
  return candidate.name === 'ManualShipmentError' && typeof candidate.code === 'string'
    && Object.hasOwn(statuses, candidate.code) && candidate.httpStatus === statuses[candidate.code]
    && typeof candidate.message === 'string'
}
