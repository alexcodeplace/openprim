import type { RateLimit, VisitorLimit } from '@openprim/util/rate-limit'

/** A `Request`, or its headers and method where your framework gives you only those. */
export type AuthRequest = { headers: Headers; method: string }

/** Somebody with a session, as an engine knows them. */
export type SessionUser = {
  userId: string
  sessionId: string
  /** The roles that were given to them. */
  roles: string[]
  tenantId?: string
}

/** Who is signed in. Every package of OpenPrim takes it as the one who does something. */
export type Principal = {
  userId: string
  /** What they may do: everything that their roles add up to. */
  capabilities: string[]
  /** The customer or team that they act for. */
  tenantId?: string
  sessionId: string
  /** Their roles with all lower ones, so `roles.includes('editor')` is true for an administrator, too. */
  roles: string[]
}

export type SignInCredentials = {
  email: string
  password: string
}

export type SessionTokens = {
  principal: SessionUser
  /** For the next requests. */
  accessToken: string
  /** For new tokens, once. Left out when the browser keeps the one it has, or when the engine has none. */
  refreshToken?: string
}

/** What `createAuth` needs. The custom engine and Better Auth have it, and you can bring your own. */
export type AuthEngine = {
  /** Throws `InvalidSessionError` with the reason `bad_credentials` when they do not belong together. */
  signIn(credentials: SignInCredentials, request: AuthRequest): Promise<SessionTokens>
  /** Who the token belongs to, or null when it is wrong or has ended. Throws only when that could not be found out. */
  verifySession(accessToken: string): Promise<SessionUser | null>
  /** New tokens, or null when the session has ended. */
  refresh(refreshToken: string): Promise<SessionTokens | null>
  /** Ends the session of these tokens. One of them can be missing or too old. */
  signOut(tokens: { accessToken?: string; refreshToken?: string }): Promise<void>
}

export type { RateLimit, VisitorLimit } from '@openprim/util/rate-limit'

/** Both are asked before a password is looked at. Give them numbers of their own. */
export type SignInLimits = {
  /** How often somebody may try one email. The rate limiter of Cloudflare fits as it is, and so does `dbRateLimit`. */
  rateLimit?: RateLimit
  /** How often one visitor may try, whatever the email: `limitVisitors(…)` from `@openprim/util/rate-limit`. */
  visitorLimit?: VisitorLimit
}

export type EndSessionsOptions = {
  /**
   * Leaves the keys alone that work without a session, such as those for scripts and those of connected apps. For a user who only
   * wants to sign out everywhere, or changes the password as a routine.
   */
  keepTokens?: boolean
}

/** A user as an administrator sees it. */
export type AuthUser = {
  userId: string
  email: string
  /** The roles that were given to them, without the lower ones. */
  roles: string[]
  status: 'active' | 'disabled'
  createdAt: Date
}

export type KeepOneOptions<Role extends string = string> = {
  /**
   * A role that somebody has to keep, such as `admin`. The change is refused with `LastOfRoleError` when this user is the last active
   * one who has it, also when two administrators remove each other at the same moment.
   */
  keepOne?: Role
}
