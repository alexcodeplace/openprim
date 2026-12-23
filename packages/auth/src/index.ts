export { UserActivationError, isUserActivationError } from './user-activation.js'
export type { UserActivationErrorCode } from './user-activation.js'
/** @openprim/auth core — zero runtime dependency seam. */

export type Principal = {
  userId: string
  sessionId: string
  roles: string[]
  capabilities?: string[]
  tenantId?: string
}

export type Session = {
  id: string
  userId: string
  expiresAt: Date
}

export type SignInCredentials = {
  email: string
  password: string
}

export type SignInResult = {
  principal: Principal
  accessToken: string
  refreshToken: string
}

export type RefreshResult = {
  principal: Principal
  accessToken: string
  refreshToken?: string
}

export type CreateUserInput = {
  email: string
  password: string
  roles?: string[]
}

export type EndSessionsOptions = {
  /**
   * Leaves the tokens alone that work without a session, such as service tokens and those of connected apps. For a user who only
   * wants to sign out everywhere, or changes the password as a routine.
   */
  keepTokens?: boolean
}

/** What an engine has that can end everything a user is signed in with. */
export type SessionEnder = {
  /** Ends all sessions and tokens of a user, on all devices. */
  endSessions(userId: string, options?: EndSessionsOptions): Promise<void>
}

export type RateLimitScope = 'auth.login' | 'auth.refresh'

/** Asked before a sign-in with the email in lower case, and before a refresh with the start of the token's hash. */
export type RateLimitHook = (
  scope: RateLimitScope,
  subjectKey: string,
) => Promise<{ allowed: boolean }>

export type AuthEngine = {
  /** The cookie with the access token. `getSession` reads it unless it is given another name. */
  readonly accessCookieName?: string
  signIn(credentials: SignInCredentials): Promise<SignInResult>
  signOut(sessionId: string, refreshToken?: string): Promise<void>
  /** Who the token belongs to, or null when it is wrong or has ended. Throws only when that could not be found out. */
  verifySession(token: string): Promise<Principal | null>
  refresh(refreshToken: string): Promise<RefreshResult | null>
  createUser(input: CreateUserInput): Promise<{ userId: string }>
  /** Sets a new password and ends all sessions and tokens of the user. */
  setPassword(userId: string, password: string, options?: EndSessionsOptions): Promise<void>
  verifyPassword(password: string, storedHash: string): Promise<boolean>
}

/** A user as an administrator sees it. */
export type AuthUser = {
  id: string
  email: string
  roles: string[]
  status: 'active' | 'disabled'
  createdAt: string
}

export type KeepOneOptions = {
  /**
   * A role that somebody has to keep, such as `admin`. The change is refused with `LastOfRoleError` when this user is the last active
   * one who has it, also when two administrators remove each other at the same moment.
   */
  keepOne?: string
}

export interface UserAdminEngine {
  listUsers(opts?: { limit?: number; offset?: number; role?: string; status?: AuthUser['status'] }): Promise<{ users: AuthUser[]; total: number }>
  setUserRoles(userId: string, roles: string[], options?: KeepOneOptions): Promise<void>
  disableUser(userId: string, options?: KeepOneOptions): Promise<void>
  enableUser(userId: string): Promise<void>
}

/** What the custom engine can do on top of the others. */
export type CustomEngine = AuthEngine & UserAdminEngine & SessionEnder & {
  /** One user, or null. */
  getUser(by: { id: string } | { email: string }): Promise<AuthUser | null>
  /** Without a password, nobody can sign in with one until `setPassword`. Throws `EmailTakenError` for an address that is taken. */
  createUser(input: Omit<CreateUserInput, 'password'> & { password?: string }): Promise<{ userId: string }>
  /** Signs a user in without a password, for example after a link by email. Check first that it is really this user. */
  startSession(userId: string): Promise<SignInResult>
}

export class AuthError extends Error {}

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

export class RevokedSessionError extends AuthError {
  get publicError() { return { code: 'SESSION_REVOKED', status: 401 } }
  override readonly name = 'RevokedSessionError'
  constructor(
    message: string,
    readonly userId?: string,
  ) {
    super(message)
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
  constructor(
    message: string,
    readonly scope?: string,
  ) {
    super(message)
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

export class EngineMismatchError extends AuthError {
  override readonly name = 'EngineMismatchError'
  constructor(message: string) {
    super(message)
  }
}

export class PermissionDeniedError extends AuthError {
  get publicError() { return { code: 'PERMISSION_DENIED', status: 403 } }
  override readonly name = 'PermissionDeniedError'
  constructor(
    message: string,
    readonly permission: string,
    readonly principal: Principal | null,
  ) {
    super(message)
  }
}

export class RoleDeniedError extends AuthError {
  get publicError() { return { code: 'ROLE_DENIED', status: 403 } }
  override readonly name = 'RoleDeniedError'
  constructor(
    message: string,
    readonly role: string,
    readonly principal: Principal | null,
  ) {
    super(message)
  }
}

export class UserNotFoundError extends AuthError {
  get publicError() { return { code: 'USER_NOT_FOUND', status: 404 } }
  override readonly name = 'UserNotFoundError'
  constructor(
    message: string,
    readonly userId: string,
  ) {
    super(message)
  }
}

export type GetSessionOptions = {
  /** Defaults to the name in the engine, and without one to `access_token`. */
  accessCookieName?: string
}

const _cookieReCache = new Map<string, RegExp>()

function cookieRe(name: string): RegExp {
  const cached = _cookieReCache.get(name)
  if (cached) return cached
  const re = new RegExp(`(?:^|;\\s*)${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}=([^;]+)`)
  _cookieReCache.set(name, re)
  return re
}

function readToken(headers: HeadersInit, cookieName: string): string | null {
  try {
    const h = headers instanceof Headers ? headers : new Headers(headers)
    const auth = h.get('authorization')
    const bearer = auth?.startsWith('Bearer ') ? auth.slice(7).trim() : ''
    if (bearer) return bearer
    const m = (h.get('cookie') ?? '').match(cookieRe(cookieName))
    return m?.[1]?.trim() || null
  } catch {
    return null
  }
}

/** Errors with which an engine says that the visitor is not signed in. */
const SIGNED_OUT = new Set<unknown>(['InvalidSessionError', 'RevokedSessionError'])

/** Who sent the request, or null when nobody is signed in. Throws `SessionCheckError` when that could not be found out. */
export async function getSession(
  headers: HeadersInit,
  engine: AuthEngine,
  opts?: GetSessionOptions,
): Promise<Principal | null> {
  const token = readToken(headers, opts?.accessCookieName ?? engine.accessCookieName ?? 'access_token')
  if (!token) return null
  try {
    return await engine.verifySession(token)
  } catch (error) {
    if (error instanceof Error && SIGNED_OUT.has(error.name)) return null
    throw new SessionCheckError({ cause: error })
  }
}

export function createAuth(engine: AuthEngine) {
  return {
    getSession: (headers: HeadersInit, opts?: GetSessionOptions) =>
      getSession(headers, engine, opts),
    signIn: (credentials: SignInCredentials) => engine.signIn(credentials),
    signOut: (sessionId: string, refreshToken?: string) => engine.signOut(sessionId, refreshToken),
    refresh: (refreshToken: string) => engine.refresh(refreshToken),
  }
}

export function hasPermission(principal: Principal, permission: string): boolean {
  return principal.capabilities?.includes(permission) ?? false
}

export function isAtLeastRole(
  principal: Principal,
  role: string,
  hierarchy: readonly string[],
): boolean {
  const targetIdx = hierarchy.indexOf(role)
  if (targetIdx < 0) return false
  for (const r of principal.roles) {
    const idx = hierarchy.indexOf(r)
    if (idx >= 0 && idx >= targetIdx) return true
  }
  return false
}

export function requirePermission(permission: string) {
  return (principal: Principal | null): Principal => {
    if (!principal) {
      throw new InvalidSessionError('no session', 'missing_principal')
    }
    if (!hasPermission(principal, permission)) {
      throw new PermissionDeniedError(`permission denied: ${permission}`, permission, principal)
    }
    return principal
  }
}

/**
 * Role gate — the role-based twin of `requirePermission`. Returns a resolver:
 *   - `principal == null`              → throws `InvalidSessionError`
 *   - `!isAtLeastRole(p, role, hier)`  → throws `RoleDeniedError`
 *   - else                             → returns the principal
 *
 * Use with engines that populate `Principal.roles` (the custom engine does; `requirePermission`
 * is capability-based and inert there). Host admin guard:
 * `requireRole('admin', HIERARCHY)(await getSession(headers, engine))`.
 */
export function requireRole(role: string, hierarchy: readonly string[]) {
  return (principal: Principal | null): Principal => {
    if (!principal) {
      throw new InvalidSessionError('no session', 'missing_principal')
    }
    if (!isAtLeastRole(principal, role, hierarchy)) {
      throw new RoleDeniedError(`role denied: ${role}`, role, principal)
    }
    return principal
  }
}
