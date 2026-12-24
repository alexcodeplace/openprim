/** Required fraud evidence is missing or malformed; EARN callers must not treat this as a pass. */
export class FraudContextError extends Error {
  override readonly name = 'FraudContextError'
  readonly code = 'FRAUD_CONTEXT_INVALID'
  constructor(readonly field: string, message = 'FRAUD_CONTEXT_INVALID') { super(message) }
}
export function isFraudContextError(error: unknown): error is FraudContextError {
  if (!error || typeof error !== 'object') return false
  const value = error as Record<string, unknown>
  return value.name === 'FraudContextError' && value.code === 'FRAUD_CONTEXT_INVALID'
    && typeof value.field === 'string' && typeof value.message === 'string'
}
