import { eq } from 'drizzle-orm'
import { boolean, pgTable, text, timestamp, varchar } from 'drizzle-orm/pg-core'
import { betterAuth, type BetterAuthOptions } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { APIError, createAuthMiddleware, isAPIError } from 'better-auth/api'
import { jwt } from 'better-auth/plugins'
import type { PostgresTransaction, TransactionalDatabase } from '@openprim/db'
import type { Auth } from './create-auth.js'
import { EmailTakenError, InvalidSessionError, RateLimitedError, SessionCheckError } from './errors.js'
import { addCookies, ask, createGuard } from './guard.js'
import type { Roles } from './roles.js'
import type { AuthRequest, EndSessionsOptions, SessionUser, SignInLimits } from './types.js'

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

export type BetterAuthConfig<R extends Roles = Roles, S extends typeof betterAuthSchema = typeof betterAuthSchema> = {
  db: TransactionalDatabase<S> | PostgresTransaction<S>
  roles: R
  /**
   * The roles of a user, because Better Auth keeps none. An empty list keeps somebody out. Without this function, everybody who signs in
   * has the role `user`.
   */
  getRoles?(userId: string): Promise<readonly string[]>
  /** At least 32 random characters. */
  secret: string
  /** The public URL of the auth handler, on your site. A change that comes from another website is refused. With https, cookies are Secure. */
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
   * Ends the keys that Better Auth does not know, whenever the sessions of a user end: a password reset, a new password and `endSessions`.
   * The sessions have ended by then.
   */
  endTokens?: (db: TransactionalDatabase<S> | PostgresTransaction<S>, userId: string) => Promise<void>
  /**
   * How long a JWT from `/token` or the `set-auth-jwt` header works, in seconds. A service that only checks its signature
   * accepts it until then, also after a sign-out or a new password. Defaults to 900, which is 15 minutes.
   */
  jwtExpiresInSeconds?: number
} & SignInLimits

export type BetterAuth<Role extends string = string> = Auth<Role> & {
  /** Without `name`, it is the part of the address before the @. Throws `EmailTakenError` for an address that is taken. */
  createUser(input: { email: string; password: string; name?: string }): Promise<{ userId: string }>
  /** Ends all sessions of a user, on all devices, and what `endTokens` ends. */
  endSessions(userId: string, options?: EndSessionsOptions): Promise<void>
  /** Answers the requests to `baseURL`: Better Auth's own routes. */
  handler(request: Request): Promise<Response>
}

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

/** What Better Auth says when an address and a password do not belong together. */
const NOT_SIGNED_IN = new Set<unknown>(['INVALID_EMAIL_OR_PASSWORD', 'INVALID_EMAIL'])

function assertBaseURL(value: string): void {
  const url = typeof value === 'string' && URL.canParse(value) ? new URL(value) : null
  if (url?.protocol !== 'https:' && url?.protocol !== 'http:') {
    throw new TypeError('baseURL must be the absolute http(s) URL of the auth handler')
  }
}

/** `createBetterAuth`, with what the OIDC provider adds to it. */
export function createBetterAuthWith<const R extends Roles, S extends typeof betterAuthSchema>(
  config: BetterAuthConfig<R, S>,
  contribution?: RuntimeContribution,
): BetterAuth<keyof R & string> {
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
  const { assertOrigin, assertSafe, principalOf, requireRole } = createGuard([new URL(config.baseURL).origin], config.roles, config.getRoles)

  /** Better Auth's own limiter counts only by visitor, and only requests to `handler`. */
  async function assertLimits(email: string, request: AuthRequest): Promise<void> {
    await config.visitorLimit?.check(request, 'auth:login')
    if (config.rateLimit && !(await config.rateLimit.limit({ key: `auth:login:email:${email.toLowerCase()}` })).success) throw new RateLimitedError()
  }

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
        // Better Auth runs this before it looks at the password. `signIn` has asked already, and comes without a request.
        const email: unknown = ctx.path === '/sign-in/email' ? ctx.body?.email : undefined
        if (typeof email === 'string' && ctx.request) {
          await assertLimits(email, ctx.request).catch((error: unknown) => {
            // By its name, because `limitVisitors` can come from another copy of the package.
            if (error instanceof Error && error.name === 'RateLimitedError') throw new APIError('TOO_MANY_REQUESTS', { message: 'Too many requests. Please try again later.' })
            throw error
          })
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

  /**
   * Whose session these cookies are, or null when they have none. Throws when that could not be found out. Better Auth writes its cookies
   * itself, here into `answer`: it extends a session once a day, and takes the cookies of an ended one back.
   */
  async function readSession(cookie: string, answer?: Headers): Promise<SessionUser | null> {
    try {
      const { headers, response } = await auth.api.getSession({
        headers: new Headers({ cookie }), returnHeaders: true, ...(answer ? {} : { query: { disableRefresh: true } }),
      })
      if (answer) addCookies(answer, headers.getSetCookie())
      return response?.user ? { userId: response.user.id, sessionId: response.session.id, roles: ['user'] } : null
    } catch (error) {
      // The session ended while Better Auth was extending it. A failure of the database has another status.
      if (isAPIError(error) && error.status === 'UNAUTHORIZED') return null
      throw error
    }
  }

  const getSession: BetterAuth['getSession'] = async (request, answer) => {
    const cookie = request.headers.get('cookie') ?? ''
    if (!cookie.includes(`${sessionCookieName}=`)) return null
    assertSafe(request)
    return ask(async () => {
      const user = await readSession(cookie, answer)
      return user && principalOf(user)
    })
  }

  return {
    endSessions,
    getSession,
    require: requireRole(getSession),

    async signIn(request, { email, password }, answer) {
      assertOrigin(request)
      await assertLimits(email, request)
      const { headers } = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true }).catch((error: unknown) => {
        if (isAPIError(error) && NOT_SIGNED_IN.has(error.body?.code)) throw new InvalidSessionError('invalid credentials', 'bad_credentials')
        throw error
      })
      const cookies = headers.getSetCookie()
      const user = await readSession(cookies.map((each) => each.split(';')[0]).join('; '))
      if (!user) throw new InvalidSessionError('the session ended during sign-in', 'session_ended')
      const principal = await principalOf(user)
      addCookies(answer, cookies)
      return principal
    },

    async signOut(request, answer) {
      assertOrigin(request)
      const cookie = request.headers.get('cookie') ?? ''
      const found = await readSession(cookie).then((user) => ({ user, error: undefined }), (error: unknown) => ({ user: null, error }))
      // This route takes the cookies back, and lets plugins end what belongs to the session, such as its OIDC tokens.
      const { headers } = await auth.api.signOut({ headers: new Headers({ cookie }), returnHeaders: true })
      addCookies(answer, headers.getSetCookie())
      if (found.error) throw new SessionCheckError({ cause: found.error })
      // It only logs a failed delete, so deleting the row here is what guarantees the sign-out.
      const { user } = found
      if (user) await ask(() => config.db.delete(baSession).where(eq(baSession.id, user.sessionId)).then(() => null))
    },

    async createUser({ email, password, name = email.split('@')[0] ?? 'user' }) {
      const { user } = await auth.api.signUpEmail({
        body: { email, password, name, ...(config.verificationCallbackURL ? { callbackURL: config.verificationCallbackURL } : {}) },
      }).catch((error: unknown) => {
        if (isAPIError(error) && String(error.body?.code).startsWith('USER_ALREADY_EXISTS')) throw new EmailTakenError()
        throw error
      })
      return { userId: user.id }
    },

    handler: (request) => auth.handler(request),
  }
}
