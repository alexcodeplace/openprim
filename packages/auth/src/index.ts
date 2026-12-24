/** @openprim/auth: signing in, staying signed in and signing out, for every engine. */
export { createAuth } from './create-auth.js'
export type { Auth, AuthOptions, SessionCookie } from './create-auth.js'
export {
  AuthError,
  EmailTakenError,
  InvalidSessionError,
  isEmailTakenError,
  isLastOfRoleError,
  isSessionCheckError,
  LastOfRoleError,
  RateLimitedError,
  RoleDeniedError,
  SessionCheckError,
  UserNotFoundError,
  WrongOriginError,
} from './errors.js'
export type { Roles } from './roles.js'
export type {
  AuthEngine,
  AuthRequest,
  AuthUser,
  EndSessionsOptions,
  KeepOneOptions,
  Principal,
  RateLimit,
  SessionTokens,
  SessionUser,
  SignInCredentials,
  VisitorLimit,
} from './types.js'
export { UserActivationError, isUserActivationError } from './user-activation.js'
export type { UserActivationErrorCode } from './user-activation.js'
