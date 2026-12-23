import { eq } from 'drizzle-orm'
import { boolean, pgTable, text, timestamp, varchar } from 'drizzle-orm/pg-core'
import { betterAuth, type BetterAuthOptions } from 'better-auth'
import { parseSetCookieHeader } from 'better-auth/cookies'
import { makeSignature } from 'better-auth/crypto'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { APIError, createAuthMiddleware, isAPIError } from 'better-auth/api'
import { jwt } from 'better-auth/plugins'
import type { PostgresTransaction, TransactionalDatabase } from '@openprim/db'
import {
  EngineMismatchError, RateLimitedError,
  type AuthEngine, type EndSessionsOptions, type Principal, type RateLimitHook, type SessionEnder, type SignInResult,
} from './index.js'

export const platformAccounts = pgTable('platform_accounts', {
  id: text('id').primaryKey(),
  email: varchar('email', { length: 255 }).notNull().unique(),
  name: varchar('name', { length: 255 }),
  emailVerified: boolean('emailVerified').default(false),
  image: text('avatar_url'),
  createdAt: timestamp('created_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
})

export const baSession = pgTable('session', {
  id: text('id').primaryKey(),
  token: text('token').notNull().unique(),
  userId: text('userId').notNull(),
  expiresAt: timestamp('expiresAt', { withTimezone: true }).notNull(),
  createdAt: timestamp('createdAt', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updatedAt', { withTimezone: true }).notNull(),
  ipAddress: text('ipAddress'),
  userAgent: text('userAgent'),
})

export const baAccount = pgTable('account', {
  id: text('id').primaryKey(),
  userId: text('userId').notNull(),
  accountId: text('accountId').notNull(),
  providerId: text('providerId').notNull(),
  accessToken: text('accessToken'),
  refreshToken: text('refreshToken'),
  idToken: text('idToken'),
  expiresAt: timestamp('expiresAt', { withTimezone: true }),
  password: text('password'),
  createdAt: timestamp('createdAt', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updatedAt', { withTimezone: true }).notNull(),
  accessTokenExpiresAt: timestamp('accessTokenExpiresAt', { withTimezone: true }),
  refreshTokenExpiresAt: timestamp('refreshTokenExpiresAt', { withTimezone: true }),
  scope: text('scope'),
})

export const baVerification = pgTable('verification', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: timestamp('expiresAt', { withTimezone: true }).notNull(),
  createdAt: timestamp('createdAt', { withTimezone: true }),
  updatedAt: timestamp('updatedAt', { withTimezone: true }),
})

export const baJwks = pgTable('jwks', {
  id: text('id').primaryKey(),
  publicKey: text('publicKey').notNull(),
  privateKey: text('privateKey').notNull(),
  createdAt: timestamp('createdAt', { withTimezone: true }).notNull(),
  expiresAt: timestamp('expiresAt', { withTimezone: true }),
  alg: text('alg'),
  crv: text('crv'),
})

export const betterAuthSchema = {
  platformAccounts,
  baSession,
  baAccount,
  baVerification,
  baJwks,
}

export type BetterAuthGithubProviderConfig = {
  clientId: string
  clientSecret: string
  redirectURI?: string
}

export type BetterAuthResetPasswordInput = {
  email: string
  url: string
  token: string
}

export type BetterAuthVerificationEmailInput = {
  email: string
  url: string
  token: string
}

export type BetterAuthEngineConfig<S extends typeof betterAuthSchema = typeof betterAuthSchema> = {
  db: TransactionalDatabase<S> | PostgresTransaction<S>
  /** At least 32 random characters. */
  secret: string
  /** The public URL of the auth handler. With https, session cookies are Secure. */
  baseURL: string
  cookiePrefix?: string
  /** Suppress automatic get-session JWT headers; explicit token/JWKS endpoints remain enabled. Defaults to false. */
  disableSettingJwtHeader?: boolean
  /** Require authenticated explicit provider linking; omitted/false preserves verified same-email sign-in linking. */
  disableImplicitLinking?: boolean
  github?: BetterAuthGithubProviderConfig
  sendResetPassword?: (input: BetterAuthResetPasswordInput) => Promise<void>
  sendVerificationEmail?: (input: BetterAuthVerificationEmailInput) => Promise<void>
  verificationCallbackURL?: string
  /**
   * Asked before every sign-in with a password, through `engine.signIn` or `handler`, with `auth.login` and the email in lower
   * case. Better Auth's own limiter counts only the requests to `handler`.
   */
  rateLimit?: RateLimitHook
  /**
   * Ends the tokens that the engine does not know, such as API keys, whenever it ends the sessions of a user: a password reset, a new
   * password and `endSessions`. The sessions have ended by then.
   */
  endTokens?: (db: TransactionalDatabase<S> | PostgresTransaction<S>, userId: string) => Promise<void>
  /**
   * How long a JWT from `/token` or the `set-auth-jwt` header works, in seconds. A service that only checks its signature
   * accepts it until then, also after a sign-out or a new password. Defaults to 900, which is 15 minutes.
   */
  jwtExpiresInSeconds?: number
}

export type BetterAuthRuntime = {
  engine: AuthEngine & SessionEnder
  handler(request: Request): Promise<Response>
}

function readSessionCookieValue(setCookieHeader: string | null, sessionCookieName: string): string | null {
  if (!setCookieHeader) return null
  return parseSetCookieHeader(setCookieHeader).get(sessionCookieName)?.value ?? null
}

/**
 * Better-auth adapter (session-cookie + JWT, bcrypt KDF).
 * NOT wire-compatible with engine-custom — different KDF + session tables.
 */
type RuntimeAuth = {
  handler(request: Request): Promise<Response>
  api: Pick<ReturnType<typeof betterAuth>['api'], 'signInEmail' | 'getSession' | 'signUpEmail' | 'signOut'>
  $context: Promise<{ secret: string; internalAdapter: { deleteUserSessions(userId: string): Promise<void> } }>
}

type RuntimeContribution = {
  schema: Record<string, unknown>
  create: (options: BetterAuthOptions) => RuntimeAuth
  /** Ends what outlives the user's sessions, after the password was reset or changed. */
  revokeUserTokens: (userId: string) => Promise<void>
}

function assertBaseURL(value: string): void {
  const url = typeof value === 'string' && URL.canParse(value) ? new URL(value) : null
  if (url?.protocol !== 'https:' && url?.protocol !== 'http:') {
    throw new TypeError('baseURL must be the absolute http(s) URL of the auth handler')
  }
}

/** Internal assembly seam; existing mappings and hardened engine bodies remain authoritative. */
export function createBetterAuthRuntimeWithContributions<S extends typeof betterAuthSchema>(
  config: BetterAuthEngineConfig<S>,
  contribution?: RuntimeContribution,
): BetterAuthRuntime {
  // Better Auth would replace a missing secret with one that is public.
  if (typeof config.secret !== 'string' || config.secret.trim() === '') throw new TypeError('secret must be set')
  assertBaseURL(config.baseURL)
  const jwtExpiresInSeconds = config.jwtExpiresInSeconds ?? 900
  if (!Number.isSafeInteger(jwtExpiresInSeconds) || jwtExpiresInSeconds < 1) {
    throw new TypeError('jwtExpiresInSeconds must be a whole number of at least 1')
  }
  const cookiePrefix = config.cookiePrefix ?? 'platform'
  const secureCookiePrefix = config.baseURL.startsWith('https://') ? '__Secure-' : ''
  const sessionCookieName = `${secureCookiePrefix}${cookiePrefix}.session_token`
  const github = config.github

  /** Ends what outlives the sessions of a user. */
  async function endTokens(userId: string): Promise<void> {
    await contribution?.revokeUserTokens(userId)
    await config.endTokens?.(config.db, userId)
  }

  async function endSessions(userId: string, options?: EndSessionsOptions): Promise<void> {
    // The sessions first, because a session can get new tokens.
    await (await auth.$context).internalAdapter.deleteUserSessions(userId)
    if (!options?.keepTokens) await endTokens(userId)
  }

  const auth: RuntimeAuth = (contribution?.create ?? betterAuth)({
    database: drizzleAdapter(config.db, {
      provider: 'pg',
      schema: {
        ...contribution?.schema,
        user: platformAccounts,
        session: baSession,
        account: baAccount,
        verification: baVerification,
        jwks: baJwks,
      },
    }),
    secret: config.secret,
    baseURL: config.baseURL,
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: false,
      // Better Auth ends the sessions only after this hook, so an error in it would leave them open. They go first here.
      revokeSessionsOnPasswordReset: true,
      onPasswordReset: ({ user }: { user: { id: string } }) => endSessions(user.id),
      ...(config.sendResetPassword
        ? {
            sendResetPassword: async ({ user, url, token }: {
              user: { email: string }
              url: string
              token: string
            }) => config.sendResetPassword!({ email: user.email, url, token }),
          }
        : {}),
    },
    ...(config.sendVerificationEmail
      ? {
          emailVerification: {
            sendOnSignUp: true,
            sendVerificationEmail: async ({ user, url, token }: {
              user: { email: string }
              url: string
              token: string
            }) => config.sendVerificationEmail!({ email: user.email, url, token }),
          },
        }
      : {}),
    ...(github
      ? {
          socialProviders: {
            github: {
              clientId: github.clientId,
              clientSecret: github.clientSecret,
              ...(github.redirectURI ? { redirectURI: github.redirectURI } : {}),
            },
          },
          account: {
            accountLinking: {
              enabled: true,
              allowDifferentEmails: false,
              requireLocalEmailVerified: true,
              disableImplicitLinking: config.disableImplicitLinking ?? false,
            },
          },
        }
      : {}),
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // Better Auth runs this for `signIn` and for requests to `handler`, before it looks at the password.
        const email: unknown = ctx.path === '/sign-in/email' ? ctx.body?.email : undefined
        if (config.rateLimit && typeof email === 'string' && !(await config.rateLimit('auth.login', email.toLowerCase())).allowed) {
          throw new APIError('TOO_MANY_REQUESTS', { message: 'Too many requests. Please try again later.' })
        }
        // Whoever changes a password expects everybody else to be signed out. Better Auth leaves that to the client.
        if (ctx.path === '/change-password') return { context: { body: { ...ctx.body, revokeOtherSessions: true } } }
      }),
      after: createAuthMiddleware(async (ctx) => {
        const userId = ctx.path === '/change-password' ? ctx.context.newSession?.user.id : undefined
        if (userId) await endTokens(userId)
      }),
    },
    session: {
      strategy: 'jwt' as const,
      maxAge: 30 * 24 * 60 * 60,
    } as Record<string, unknown>,
    plugins: [
      jwt({
        disableSettingJwtHeader: config.disableSettingJwtHeader ?? false,
        jwt: { expirationTime: `${jwtExpiresInSeconds}s` },
      }),
    ],
    advanced: {
      generateId: () => crypto.randomUUID(),
      cookiePrefix,
    } as Record<string, unknown>,
  })

  function toPrincipal(userId: string, sessionId: string, roles: string[] = ['user']): Principal {
    return { userId, sessionId, roles }
  }

  /** The session of this cookie, or null when it has none. Throws when that could not be found out. */
  async function readSession(cookieValue: string) {
    try {
      return await auth.api.getSession({ headers: new Headers({ cookie: `${sessionCookieName}=${cookieValue}` }) })
    } catch (error) {
      // The session ended while Better Auth was extending it. A failure of the database has another status.
      if (isAPIError(error) && error.status === 'UNAUTHORIZED') return null
      throw error
    }
  }

  const engine: AuthEngine & SessionEnder = {
    endSessions,

    async signIn({ email, password }): Promise<SignInResult> {
      const res = await auth.api.signInEmail({
        body: { email, password },
        returnHeaders: true,
      }).catch((error: unknown) => {
        if (isAPIError(error) && error.status === 'TOO_MANY_REQUESTS') throw new RateLimitedError('rate limited', 'auth.login')
        throw error
      })
      const setCookie = res.headers.get('set-cookie')
      const cookieValue = readSessionCookieValue(setCookie, sessionCookieName)
      if (!cookieValue) throw new Error('invalid credentials')

      const session = await readSession(cookieValue)
      if (!session?.user) throw new Error('invalid credentials')

      const principal = toPrincipal(session.user.id, session.session.id)
      return {
        principal,
        accessToken: cookieValue,
        refreshToken: cookieValue,
      }
    },

    async signOut(sessionId: string): Promise<void> {
      const [session] = await config.db.select({ token: baSession.token }).from(baSession).where(eq(baSession.id, sessionId))
      if (session) {
        // Plugins end what belongs to a session, such as its OIDC tokens, only when it ends inside a request.
        const { secret } = await auth.$context
        const cookie = encodeURIComponent(`${session.token}.${await makeSignature(session.token, secret)}`)
        await auth.api.signOut({ headers: new Headers({ cookie: `${sessionCookieName}=${cookie}` }) })
      }
      // That endpoint only logs a failed delete, so deleting the row here is what guarantees the sign-out.
      await config.db.delete(baSession).where(eq(baSession.id, sessionId))
    },

    async verifySession(token: string): Promise<Principal | null> {
      const session = await readSession(token)
      if (!session?.user) return null
      return toPrincipal(session.user.id, session.session.id)
    },

    async refresh(refreshToken: string) {
      const session = await readSession(refreshToken)
      if (!session?.user) return null
      return {
        principal: toPrincipal(session.user.id, session.session.id),
        accessToken: refreshToken,
      }
    },

    async createUser({ email, password, roles }) {
      if (roles !== undefined) {
        throw new EngineMismatchError(
          'createUser roles not supported by engine-better-auth — assign roles via a better-auth admin plugin',
        )
      }
      const res = await auth.api.signUpEmail({
        body: {
          email,
          password,
          name: email.split('@')[0] ?? 'user',
          ...(config.verificationCallbackURL
            ? { callbackURL: config.verificationCallbackURL }
            : {}),
        },
      })
      if (!res?.user?.id) throw new Error('create failed')
      return { userId: res.user.id }
    },

    async setPassword(_userId: string, _password: string): Promise<void> {
      throw new EngineMismatchError(
        'setPassword not supported by engine-better-auth — use the better-auth change-password handler',
      )
    },

    async verifyPassword(_password: string, _storedHash: string): Promise<boolean> {
      throw new EngineMismatchError(
        'verifyPassword not supported by engine-better-auth — route credentials through the better-auth sign-in handler',
      )
    },
  }

  return {
    engine,
    handler: (request) => auth.handler(request),
  }
}

