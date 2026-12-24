export class AuthError extends Error {}

/** Nobody is signed in, or the email and the password do not belong together. */
export class InvalidSessionError extends AuthError {
  get publicError() { return { code: this.reason === 'bad_credentials' ? 'INVALID_CREDENTIALS' : 'INVALID_SESSION', status: 401 } }
  override readonly name = 'InvalidSessionError'
  constructor(
    message: string,
    readonly reason?: string,
  ) {
    super(message)
  }
}

/** A change that a page of another website asked for. */
export class WrongOriginError extends AuthError {
  get publicError() { return { code: 'WRONG_ORIGIN', status: 403 } }
  override readonly name = 'WrongOriginError'
  constructor() {
    super('this request comes from another website')
  }
}

/** Somebody is signed in and has a lower role. */
export class RoleDeniedError extends AuthError {
  get publicError() { return { code: 'ROLE_DENIED', status: 403 } }
  override readonly name = 'RoleDeniedError'
  constructor(readonly role: string) {
    super(`this needs the role ${role}`)
  }
}

/** The session could not be checked, for example because the database did not answer. `cause` has the reason, for your log. */
export class SessionCheckError extends AuthError {
  get publicError() { return { code: 'AUTH_SESSION_CHECK_FAILED', status: 503 } }
  override readonly name = 'SessionCheckError'
  readonly code = 'AUTH_SESSION_CHECK_FAILED'
  constructor(options?: ErrorOptions) {
    super('the session could not be checked', options)
  }
}

export function isSessionCheckError(error: unknown): error is SessionCheckError {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'AUTH_SESSION_CHECK_FAILED'
}

export class RateLimitedError extends AuthError {
  get publicError() { return { code: 'RATE_LIMITED', status: 429 } }
  override readonly name = 'RateLimitedError'
  constructor() {
    super('too many attempts')
  }
}

/** Another user has this address. `errorResponse` keeps it inside, because it would tell strangers who has an account. */
export class EmailTakenError extends AuthError {
  override readonly name = 'EmailTakenError'
  readonly code = 'AUTH_EMAIL_TAKEN'
  readonly field = 'email'
  constructor() {
    super('another user has this email address')
  }
}

export function isEmailTakenError(error: unknown): error is EmailTakenError {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'AUTH_EMAIL_TAKEN'
}

/** The change would leave nobody with a role that somebody has to keep. */
export class LastOfRoleError extends AuthError {
  override readonly name = 'LastOfRoleError'
  readonly code = 'AUTH_LAST_OF_ROLE'
  get publicError() { return { code: 'LAST_OF_ROLE', status: 409 } }
  constructor(readonly role: string) {
    super('this is the last active user with a role that somebody has to keep')
  }
}

export function isLastOfRoleError(error: unknown): error is LastOfRoleError {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'AUTH_LAST_OF_ROLE'
}

export class UserNotFoundError extends AuthError {
  get publicError() { return { code: 'USER_NOT_FOUND', status: 404 } }
  override readonly name = 'UserNotFoundError'
  constructor(readonly userId: string) {
    super(`there is no user ${userId}`)
  }
}
