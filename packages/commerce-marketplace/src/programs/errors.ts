import { isTransactionCapabilityError } from '@openprim/db'

const statuses = {
  PROGRAM_INVALID_INPUT: 422,
  PROGRAM_NOT_FOUND: 404,
  PROGRAM_FORBIDDEN: 403,
  PROGRAM_INACTIVE: 409,
  PROGRAM_CONFLICT: 409,
  PROGRAM_INTEGRITY: 500,
} as const
export type ProgramErrorCode = keyof typeof statuses
export class ProgramError extends Error {
  get publicError() { return { code: this.code, status: this.httpStatus } }
  override readonly name = 'ProgramError'
  readonly httpStatus: number
  constructor(readonly code: ProgramErrorCode, readonly field?: string) {
    super(code)
    this.httpStatus = statuses[code]
  }
}
export function isProgramError(error: unknown): error is ProgramError {
  if (!error || typeof error !== 'object') return false
  const value = error as Record<string, unknown>
  return value.name === 'ProgramError' && typeof value.code === 'string'
    && Object.hasOwn(statuses, value.code)
    && value.httpStatus === statuses[value.code as ProgramErrorCode]
    && typeof value.message === 'string'
}
/** Persistence/provider internals never escape this public capability. */
export async function safely<T>(work: () => Promise<T>): Promise<T> {
  try { return await work() }
  catch (error) {
    if (isProgramError(error) || isTransactionCapabilityError(error)) throw error
    throw new ProgramError('PROGRAM_INTEGRITY')
  }
}
