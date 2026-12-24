import { oauthProvider, oauthProviderOpenIdConfigMetadata, oauthProviderAuthServerMetadata, type OAuthOptions } from '@better-auth/oauth-provider'
import { betterAuth, type BetterAuthOptions } from 'better-auth'
import { makeSignature } from 'better-auth/crypto'
import { eq, is } from 'drizzle-orm'
import { PgTransaction } from 'drizzle-orm/pg-core'
import { createBetterAuthWith, type BetterAuth, type BetterAuthConfig } from '../../engine-better-auth.internal.js'
import type { Roles } from '../../roles.js'
import { betterAuthOidcSchema, oauthAccessToken, oauthRefreshToken } from '../../oidc-provider-better-auth-schema.js'

/** What a visitor may know. The other codes stay inside. */
const PUBLIC_BETTER_AUTH_OPERATOR_SESSION: Partial<Record<string, { code: string; status: number }>> = {
  auth_operator_denied: { code: 'AUTH_OPERATOR_DENIED', status: 403 },
  auth_operator_unavailable: { code: 'AUTH_OPERATOR_UNAVAILABLE', status: 503 },
}

export * from '../../oidc-provider-better-auth-schema.js'

/**
 * Managed-client OIDC. The official provider owns protocol behavior.
 * Schema names, JWT mode and dynamic registration are fixed by this adapter.
 */
export type BetterAuthOidcProviderOptions = Omit<
  OAuthOptions<string[]>,
  'schema' | 'disableJwtPlugin' | 'allowDynamicClientRegistration' | 'clientPrivileges'
> & {
  /** Decides who may manage clients. The provider lets every signed-in user do it when this is missing. */
  clientPrivileges: NonNullable<OAuthOptions<string[]>['clientPrivileges']>
}

export type BetterAuthOidcConfig<R extends Roles = Roles, S extends typeof betterAuthOidcSchema = typeof betterAuthOidcSchema> =
  BetterAuthConfig<R, S> & {
    baseURL: string
    provider: BetterAuthOidcProviderOptions
    /** Server bootstrap only. The host must independently prove the operator subject. */
    operatorSession?: { authorizeSubject(userId: string): Promise<boolean> }
  }

type ProviderOptions = Omit<BetterAuthOptions, 'plugins'> & {
  plugins: [...NonNullable<BetterAuthOptions['plugins']>, ReturnType<typeof oauthProvider>]
}
type ProviderAuth = ReturnType<typeof betterAuth<ProviderOptions>>

function providerAuth(options: BetterAuthOptions, provider: BetterAuthOidcProviderOptions): ProviderAuth {
  return betterAuth<ProviderOptions>({
    ...options,
    plugins: [...(options.plugins ?? []), oauthProvider({
      ...provider,
      disableJwtPlugin: false,
      allowDynamicClientRegistration: false,
    })],
  })
}

type ProviderApi = ReturnType<typeof providerAuth>['api']

export class BetterAuthOperatorSessionError extends Error {
  get publicError() { return PUBLIC_BETTER_AUTH_OPERATOR_SESSION[this.code] }
  override readonly name = 'BetterAuthOperatorSessionError'
  constructor(readonly code: 'auth_operator_denied' | 'auth_operator_unavailable', readonly operation: 'authorize' | 'create' | 'cleanup') {
    super(code === 'auth_operator_denied' ? 'Operator session is not authorized' : 'Operator session is unavailable')
  }
}

export function isBetterAuthOperatorSessionError(value: unknown): value is BetterAuthOperatorSessionError {
  return typeof value === 'object' && value !== null && 'code' in value
    && (value.code === 'auth_operator_denied' || value.code === 'auth_operator_unavailable')
}

export type BetterAuthOperatorSession = {
  userId: string
  sessionId: string
  expiresAt: Date
  /** Server callback only. Never return, log, persist or send these headers to a browser. */
  headers: Headers
}

/** Administrative methods remain server-only and retain the provider's privilege checks. */
export type BetterAuthOidc<Role extends string = string> = BetterAuth<Role> & {
  management: {
    withOperatorSession<T>(userId: string, use: (session: BetterAuthOperatorSession) => Promise<T>): Promise<T>
    createClient: ProviderApi['adminCreateOAuthClient']
    updateClient: ProviderApi['adminUpdateOAuthClient']
    rotateClientSecret: ProviderApi['rotateClientSecret']
    deleteClient: ProviderApi['deleteOAuthClient']
  }
}

/** `createBetterAuth` that also signs people in to your other apps, as their OIDC provider. Existing users, sessions and keys go on. */
export function createBetterAuthOidc<const R extends Roles, S extends typeof betterAuthOidcSchema = typeof betterAuthOidcSchema>(
  config: BetterAuthOidcConfig<R, S>,
): BetterAuthOidc<keyof R & string> {
  const issuer = new URL(config.baseURL)
  if (issuer.protocol !== 'https:' || issuer.username || issuer.password || issuer.search || issuer.hash) {
    throw new TypeError('OIDC issuer must be an absolute HTTPS URL without credentials, query or fragment')
  }
  if (typeof config.provider.clientPrivileges !== 'function') {
    throw new TypeError('provider.clientPrivileges is required: without it every signed-in user can manage OIDC clients')
  }
  let management: BetterAuthOidc['management'] | undefined
  let openidMetadata: ((request: Request) => Promise<Response>) | undefined
  let oauthMetadata: ((request: Request) => Promise<Response>) | undefined
  const auth = createBetterAuthWith<R, S>(config, {
    schema: betterAuthOidcSchema,
    async revokeUserTokens(userId) {
      // Deleted rather than marked: the provider answers the use of a revoked token by ending the user's newer ones, too.
      await config.db.delete(oauthAccessToken).where(eq(oauthAccessToken.userId, userId))
      await config.db.delete(oauthRefreshToken).where(eq(oauthRefreshToken.userId, userId))
    },
    create(options) {
      const auth = providerAuth(options, config.provider)
      management = {
        async withOperatorSession(userId, use) {
          if (!config.operatorSession || !userId || userId.length > 200) {
            throw new BetterAuthOperatorSessionError('auth_operator_denied', 'authorize')
          }
          let authorized: boolean
          try { authorized = await config.operatorSession.authorizeSubject(userId) }
          catch { throw new BetterAuthOperatorSessionError('auth_operator_unavailable', 'authorize') }
          if (!authorized) throw new BetterAuthOperatorSessionError('auth_operator_denied', 'authorize')
          const context = await auth.$context.catch(() => { throw new BetterAuthOperatorSessionError('auth_operator_unavailable', 'create') })
          const expiresAt = new Date(Date.now() + 60_000)
          const session = await (async () => {
            try {
              if (!await context.internalAdapter.findUserById(userId)) throw new BetterAuthOperatorSessionError('auth_operator_denied', 'authorize')
              // overrideAll is required by the maintained adapter to retain this bounded expiry.
              return await context.internalAdapter.createSession(userId, false, { expiresAt }, true)
            } catch (error) {
              if (error instanceof BetterAuthOperatorSessionError) throw error
              throw new BetterAuthOperatorSessionError('auth_operator_unavailable', 'create')
            }
          })()
          if (!session) throw new BetterAuthOperatorSessionError('auth_operator_unavailable', 'create')
          const headers = new Headers({ origin: issuer.origin })
          let done = false
          try {
            const signed = async (name: string, value: string) =>
              name + '=' + encodeURIComponent(value + '.' + await makeSignature(value, context.secret))
            // Without the second cookie, the first use would extend the session to the full session lifetime.
            const cookies = await Promise.all([
              signed(context.authCookies.sessionToken.name, session.token),
              signed(context.authCookies.dontRememberToken.name, 'true'),
            ]).catch(() => { throw new BetterAuthOperatorSessionError('auth_operator_unavailable', 'create') })
            headers.set('cookie', cookies.join('; '))
            const result = await use({ userId, sessionId: session.id, expiresAt, headers })
            done = true
            return result
          } finally {
            headers.delete('cookie')
            try { await context.internalAdapter.deleteSession(session.token) }
            catch {
              // Inside a transaction, the failed delete undoes what `use` did, so the host has to hear of it. Otherwise that is
              // saved, and an error would hide it, such as a new client secret. Nobody has this session, and it ends in a minute.
              if (done && is(config.db, PgTransaction)) throw new BetterAuthOperatorSessionError('auth_operator_unavailable', 'cleanup')
              context.logger.error('An operator session could not be deleted. It ends by itself within a minute.')
            }
          }
        },
        createClient: auth.api.adminCreateOAuthClient,
        updateClient: auth.api.adminUpdateOAuthClient,
        rotateClientSecret: auth.api.rotateClientSecret,
        deleteClient: auth.api.deleteOAuthClient,
      }
      openidMetadata = oauthProviderOpenIdConfigMetadata(auth)
      oauthMetadata = oauthProviderAuthServerMetadata(auth)
      return auth
    },
  })
  if (!management) throw new Error('OIDC provider assembly failed')
  const path = issuer.pathname.replace(/\/$/, '')
  return {
    ...auth,
    management,
    handler(request) {
      const url = new URL(request.url)
      if (request.method === 'GET' && url.origin === issuer.origin) {
        if (url.pathname === path + '/.well-known/openid-configuration') {
          return openidMetadata!(request)
        }
        if (url.pathname === '/.well-known/oauth-authorization-server' + path) {
          return oauthMetadata!(request)
        }
      }
      return auth.handler(request)
    },
  }
}
