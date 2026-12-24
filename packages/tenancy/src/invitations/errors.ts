import { TenancyError } from '../index.js'

/** The link was used, taken back or replaced by a newer one, or its time is over. */
export class InvitationOverError extends TenancyError {
  get publicError() { return { code: 'INVITATION_OVER', status: 410 } }
  override readonly name = 'InvitationOverError'
  constructor() { super('this invitation does not work any more') }
}

/** Somebody is signed in with another address than the one that was invited. The link still works. */
export class InvitationAddressError extends TenancyError {
  get publicError() { return { code: 'INVITATION_OTHER_ADDRESS', status: 403 } }
  override readonly name = 'InvitationAddressError'
  constructor() { super('this invitation is for another email address') }
}

export class InvitationNotFoundError extends TenancyError {
  get publicError() { return { code: 'INVITATION_NOT_FOUND', status: 404 } }
  override readonly name = 'InvitationNotFoundError'
  constructor(readonly id: string) { super('there is no such open invitation in this team') }
}

export class InvitationEmailError extends TenancyError {
  get publicError() { return { code: 'INVALID_EMAIL', status: 422 } }
  override readonly name = 'InvitationEmailError'
  readonly field = 'email'
  constructor() { super('this is not one email address') }
}

/** Works across copies of this package. Use these, and not instanceof. */
const has = (code: string) => (error: unknown): boolean => {
  const known = typeof error === 'object' && error !== null ? (error as { publicError?: { code?: unknown } }).publicError : undefined
  return known?.code === code
}
export const isInvitationOverError = has('INVITATION_OVER') as (error: unknown) => error is InvitationOverError
export const isInvitationAddressError = has('INVITATION_OTHER_ADDRESS') as (error: unknown) => error is InvitationAddressError
export const isInvitationNotFoundError = has('INVITATION_NOT_FOUND') as (error: unknown) => error is InvitationNotFoundError
export const isInvitationEmailError = has('INVALID_EMAIL') as (error: unknown) => error is InvitationEmailError
