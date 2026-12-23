import * as oidc from 'openid-client'

/** Host-owned, single-use login state. All times are integer epoch seconds. */
export type OidcAuthorizationTransaction = {
  issuer: string
  clientId: string
  redirectUri: string
  state: string
  nonce: string
  codeVerifier: string
  createdAt: number
  expiresAt: number
  /** Opaque host context; the host must validate a return destination before using it. */
  context?: string
}

export interface OidcTransactionStore {
  put(transaction: OidcAuthorizationTransaction): Promise<void>
  /** Atomically consume once. Missing, expired, or already-consumed state returns null. */
  consume(state: string): Promise<OidcAuthorizationTransaction | null>
}

export type OidcClientConfig = {
  issuer: string
  clientId: string
  clientSecret: string
  redirectUri: string
  resource: string
  scopes: readonly string[]
  transactions: OidcTransactionStore
  fetch?: typeof globalThis.fetch
  /** Epoch seconds; defaults to the wall clock. */
  now?: () => number
  idTokenSigningAlgorithm?: 'EdDSA' | 'RS256' | 'ES256'
}

export type OidcIdentity = {
  issuer: string
  subject: string
  email?: string
  emailVerified: boolean
  name?: string
  picture?: string
}

/** Privileged host-only token material. Never serialize to a browser/renderer or log it. */
export type OidcTokenSet = {
  accessToken: string
  refreshToken?: string
  idToken?: string
  expiresAt: number
  scope?: string
  tokenType: 'Bearer'
}

export type OidcIntrospection = {
  active: boolean
  iss?: string
  sub?: string
  aud?: string | string[]
  client_id?: string
  scope?: string
  exp?: number
  sid?: string
}

export interface OidcClient {
  startAuthorization(input?: {
    prompt?: 'login' | 'create' | 'select_account'
    context?: string
  }): Promise<{
    authorizationUrl: string
    /**
     * Set it as a cookie in the response that starts the login, under the name `browserBindingCookie(authorizationUrl)`:
     * HttpOnly, Secure, SameSite=Lax, Path=/, without a Domain, for five minutes.
     */
    browserBinding: string
  }>
  /**
   * `browserBinding` is the value of that cookie, never one taken from the callback URL. It proves that the browser
   * which returns is the one that started; otherwise anybody could log a visitor in to an account of their own.
   */
  finishAuthorization(callbackUrl: string | URL, browserBinding: string | undefined): Promise<{
    identity: OidcIdentity
    tokens: OidcTokenSet
    context?: string
  }>
  refresh(refreshToken: string): Promise<OidcTokenSet>
  clientCredentials(): Promise<OidcTokenSet>
  introspect(token: string): Promise<OidcIntrospection>
  revoke(token: string, tokenTypeHint?: 'access_token' | 'refresh_token'): Promise<void>
}

/**
 * The name of the cookie for `browserBinding`, from the authorization URL or the callback URL of one login. The `__Host-`
 * prefix keeps other subdomains from setting it, and a name of its own keeps logins in two tabs apart.
 */
export function browserBindingCookie(url: string | URL): string {
  const state = new URL(String(url)).searchParams.get('state') ?? ''
  return '__Host-oidc-' + state.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 16)
}

/** Public native applications cannot keep a client secret. */
export type OidcNativeClientConfig = Omit<OidcClientConfig, 'clientSecret'> & { clientSecret?: never }

/** Native hosts own browser launch, the loopback listener and protected token custody. */
export type OidcNativeClient = Pick<OidcClient, 'refresh' | 'revoke'> & {
  startAuthorization(...input: Parameters<OidcClient['startAuthorization']>): Promise<{ authorizationUrl: string }>
  finishAuthorization(callbackUrl: string | URL): ReturnType<OidcClient['finishAuthorization']>
}

export type OidcOperation = 'discovery' | 'authorization' | 'refresh' | 'service' | 'introspection' | 'revocation'

export class OidcAuthenticationError extends Error {
  get publicError() { return { code: 'OIDC_AUTHENTICATION_FAILED', status: 401 } }
  override readonly name = 'OidcAuthenticationError'
  readonly code = 'oidc_authentication_failed'
  constructor(readonly operation: OidcOperation = 'authorization') { super('Authentication could not be completed') }
}

export function isOidcAuthenticationError(value: unknown): value is OidcAuthenticationError {
  return typeof value === 'object' && value !== null && 'code' in value
    && value.code === 'oidc_authentication_failed'
}

export class OidcUnavailableError extends Error {
  get publicError() { return { code: 'OIDC_UNAVAILABLE', status: 503 } }
  override readonly name = 'OidcUnavailableError'
  readonly code = 'oidc_unavailable'
  constructor(readonly operation: OidcOperation) { super('The identity provider is unavailable') }
}

export function isOidcUnavailableError(value: unknown): value is OidcUnavailableError {
  return typeof value === 'object' && value !== null && 'code' in value && value.code === 'oidc_unavailable'
}

/** No provider error description, token material or raw nested cause crosses this seam. */
async function operation<T>(name: OidcOperation, action: () => Promise<T>): Promise<T> {
  try { return await action() }
  catch (error) {
    if (isOidcAuthenticationError(error)) throw new OidcAuthenticationError(name)
    if (isOidcUnavailableError(error) || name === 'discovery') throw new OidcUnavailableError(name)
    if (error instanceof oidc.AuthorizationResponseError || error instanceof oidc.WWWAuthenticateChallengeError) {
      throw new OidcAuthenticationError(name)
    }
    if (error instanceof oidc.ResponseBodyError && ['invalid_grant', 'invalid_token', 'access_denied', 'login_required', 'consent_required', 'interaction_required'].includes(error.error)) {
      throw new OidcAuthenticationError(name)
    }
    if (error instanceof oidc.ClientError && error.code && ![
      'OAUTH_TIMEOUT', 'OAUTH_ABORT', 'OAUTH_RESPONSE_IS_NOT_CONFORM', 'OAUTH_RESPONSE_IS_NOT_JSON',
      'OAUTH_PARSE_ERROR', 'OAUTH_UNSUPPORTED_OPERATION',
    ].includes(error.code)) throw new OidcAuthenticationError(name)
    throw new OidcUnavailableError(name)
  }
}

function httpsUrl(value: string): URL {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw new TypeError('OIDC endpoints require an absolute HTTPS URL without credentials or fragment')
  }
  return url
}

function nativeCallbackUrl(value: string): URL {
  // Check the literal before URL normalization (which accepts decimal/hex IPv4).
  const literal = /^http:\/\/(127\.0\.0\.1|\[::1\]):([1-9]\d{0,4})\//.exec(value)
  const url = new URL(value)
  if (!literal || Number(literal[2]) < 1024 || Number(literal[2]) > 65535 || url.username || url.password || value.includes('#')
    || url.pathname === '/') {
    throw new TypeError('Native OIDC callbacks require an explicit literal loopback address, port and path')
  }
  return url
}

/**
 * Maintained OIDC code flow, S256 PKCE and signature validation over an injected
 * atomic state store. This adapter owns no credentials database or product session.
 */
async function assembleOidcClient(config: OidcClientConfig | OidcNativeClientConfig, native = false): Promise<OidcClient> {
  const issuer = httpsUrl(config.issuer)
  const parseCallback = native ? nativeCallbackUrl : httpsUrl
  const redirect = parseCallback(config.redirectUri)
  httpsUrl(config.resource)
  if (issuer.search || redirect.search || !config.clientId || (!native && !config.clientSecret)) {
    throw new TypeError('OIDC issuer/redirect must have no query and client credentials are required')
  }
  if (native && config.redirectUri.includes('?')) throw new TypeError('Native callback configuration must not contain a query')
  if (native && 'clientSecret' in config) throw new TypeError('Native OIDC clients must not configure a client secret')
  if (!config.scopes.length || config.scopes.some(scope => !scope || /\s/.test(scope))) {
    throw new TypeError('OIDC scopes must be nonempty scope tokens')
  }
  const now = config.now ?? (() => Math.floor(Date.now() / 1000))
  const scope = [...new Set(['openid', ...config.scopes])].join(' ')
  const authorizationScope = scope
  const serviceScope = config.scopes.filter(value => !['openid', 'profile', 'email', 'offline_access'].includes(value)).join(' ')
  const injectedFetch = config.fetch
  const customFetch: oidc.CustomFetch | undefined = injectedFetch
    ? (url, options) => injectedFetch(url, {
        ...options,
        // Copy a potentially SharedArrayBuffer-backed view into an owned body.
        body: options.body instanceof Uint8Array ? new Uint8Array(options.body).buffer : options.body,
      })
    : undefined
  const configuration = await oidc.discovery(
    issuer,
    config.clientId,
    {
      ...(native ? {} : { client_secret: config.clientSecret }),
      id_token_signed_response_alg: config.idTokenSigningAlgorithm ?? 'EdDSA',
    },
    native ? oidc.None() : oidc.ClientSecretBasic(config.clientSecret!),
    {
      timeout: 10,
      execute: [oidc.enableNonRepudiationChecks],
      ...(customFetch ? { [oidc.customFetch]: customFetch } : {}),
    },
  )
  const metadata = configuration.serverMetadata()
  if (metadata.issuer !== config.issuer) throw new OidcAuthenticationError()
  for (const name of ['authorization_endpoint', 'token_endpoint', 'jwks_uri', 'userinfo_endpoint', 'introspection_endpoint', 'revocation_endpoint'] as const) {
    const value = metadata[name]
    if (value !== undefined && httpsUrl(value).origin !== issuer.origin) {
      throw new TypeError('Discovered OIDC endpoints must use the configured issuer origin')
    }
  }
  if (!metadata.authorization_endpoint || !metadata.token_endpoint || !metadata.jwks_uri) {
    throw new TypeError('OIDC discovery requires authorization, token and JWKS endpoints')
  }
  if (!metadata.code_challenge_methods_supported?.includes('S256')) {
    throw new TypeError('OIDC issuer must support S256 PKCE')
  }

  function tokens(result: oidc.TokenEndpointResponse & oidc.TokenEndpointResponseHelpers): OidcTokenSet {
    const expiresIn = result.expiresIn()
    if (result.token_type.toLowerCase() !== 'bearer'
      || !result.access_token || expiresIn === undefined || !Number.isFinite(expiresIn) || expiresIn <= 0) {
      throw new OidcAuthenticationError()
    }
    return {
      accessToken: result.access_token,
      ...(result.refresh_token ? { refreshToken: result.refresh_token } : {}),
      ...(result.id_token ? { idToken: result.id_token } : {}),
      expiresAt: now() + Math.floor(expiresIn),
      ...(typeof result.scope === 'string' ? { scope: result.scope } : {}),
      tokenType: 'Bearer',
    }
  }

  return {
    async startAuthorization(input = {}) {
      return operation('authorization', async () => {
        if (input.context !== undefined && input.context.length > 1024) throw new TypeError('OIDC context is too long')
        const createdAt = now()
        const browserBinding = oidc.randomPKCECodeVerifier()
        const transaction: OidcAuthorizationTransaction = {
          issuer: config.issuer,
          clientId: config.clientId,
          redirectUri: config.redirectUri,
          // The state is public, so it carries only the hash of what the browser keeps.
          state: await oidc.calculatePKCECodeChallenge(browserBinding),
          nonce: oidc.randomNonce(),
          codeVerifier: oidc.randomPKCECodeVerifier(),
          createdAt,
          expiresAt: createdAt + 300,
          ...(input.context === undefined ? {} : { context: input.context }),
        }
        const authorizationUrl = oidc.buildAuthorizationUrl(configuration, {
          redirect_uri: config.redirectUri,
          scope: authorizationScope,
          resource: config.resource,
          response_type: 'code',
          state: transaction.state,
          nonce: transaction.nonce,
          code_challenge: await oidc.calculatePKCECodeChallenge(transaction.codeVerifier),
          code_challenge_method: 'S256',
          ...(input.prompt ? { prompt: input.prompt } : {}),
        })
        await config.transactions.put(transaction)
        return { authorizationUrl: authorizationUrl.href, browserBinding }
      })
    },

    async finishAuthorization(callbackUrl, browserBinding) {
      return operation('authorization', async () => {
        const callback = parseCallback(String(callbackUrl))
        if (callback.origin !== redirect.origin || callback.pathname !== redirect.pathname
          || callback.searchParams.getAll('state').length !== 1) throw new OidcAuthenticationError()
        const state = callback.searchParams.get('state')
        if (!state || state.length > 256) throw new OidcAuthenticationError()
        // A native app keeps its transactions to itself, so only its own logins can be found.
        if (!native && (!browserBinding || typeof browserBinding !== 'string' || browserBinding.length > 256
          || await oidc.calculatePKCECodeChallenge(browserBinding) !== state)) throw new OidcAuthenticationError()
        const transaction = await config.transactions.consume(state)
        const current = now()
        if (!transaction || transaction.state !== state || transaction.issuer !== config.issuer
          || transaction.clientId !== config.clientId || transaction.redirectUri !== config.redirectUri
          || !Number.isSafeInteger(transaction.expiresAt) || !Number.isSafeInteger(transaction.createdAt)
          || transaction.createdAt > current || transaction.expiresAt <= current
          || transaction.expiresAt - transaction.createdAt > 300
          || typeof transaction.nonce !== 'string' || !/^[A-Za-z0-9_-]{32,256}$/.test(transaction.nonce)
          || typeof transaction.codeVerifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(transaction.codeVerifier)
          || (transaction.context !== undefined && (typeof transaction.context !== 'string' || transaction.context.length > 1024))) throw new OidcAuthenticationError()

        const result = await oidc.authorizationCodeGrant(configuration, callback, {
          expectedState: transaction.state,
          expectedNonce: transaction.nonce,
          pkceCodeVerifier: transaction.codeVerifier,
          idTokenExpected: true,
        }, { resource: config.resource })
        const claims = result.claims()
        if (!claims || claims.iss !== config.issuer || typeof claims.sub !== 'string' || !claims.sub) {
          throw new OidcAuthenticationError()
        }
        const userInfo = metadata.userinfo_endpoint && config.scopes.some(scope => scope === 'email' || scope === 'profile')
          ? await oidc.fetchUserInfo(configuration, result.access_token, claims.sub) : undefined
        const profile = userInfo ?? claims
        return {
          identity: {
            issuer: claims.iss,
            subject: claims.sub,
            ...(typeof profile.email === 'string' ? { email: profile.email } : {}),
            emailVerified: profile.email_verified === true,
            ...(typeof profile.name === 'string' ? { name: profile.name } : {}),
            ...(typeof profile.picture === 'string' ? { picture: profile.picture } : {}),
          },
          tokens: tokens(result),
          ...(transaction.context === undefined ? {} : { context: transaction.context }),
        }
      })
    },

    async refresh(refreshToken) {
      return operation('refresh', async () => tokens(await oidc.refreshTokenGrant(configuration, refreshToken, { resource: config.resource })))
    },

    async clientCredentials() {
      return operation('service', async () => tokens(await oidc.clientCredentialsGrant(configuration, { resource: config.resource, scope: serviceScope })))
    },

    async introspect(token) {
      return operation('introspection', async () => {
        const result = await oidc.tokenIntrospection(configuration, token, { token_type_hint: 'access_token' })
        if (!result.active) return { active: false }
        const audience = Array.isArray(result.aud) ? result.aud : [result.aud]
        if (result.iss !== config.issuer || !audience.includes(config.resource)
          || typeof result.exp !== 'number' || !Number.isSafeInteger(result.exp) || result.exp <= now()) throw new OidcAuthenticationError()
        return {
          active: true,
          iss: result.iss,
          ...(typeof result.sub === 'string' ? { sub: result.sub } : {}),
          ...(result.aud === undefined ? {} : { aud: result.aud }),
          ...(typeof result.client_id === 'string' ? { client_id: result.client_id } : {}),
          ...(typeof result.scope === 'string' ? { scope: result.scope } : {}),
          exp: result.exp,
          ...(typeof result.sid === 'string' ? { sid: result.sid } : {}),
        }
      })
    },

    async revoke(token, tokenTypeHint = 'access_token') {
      await operation('revocation', () => oidc.tokenRevocation(configuration, token, { token_type_hint: tokenTypeHint }))
    },
  }
}

export async function createOidcClient(config: OidcClientConfig): Promise<OidcClient> {
  return operation('discovery', () => assembleOidcClient(config))
}

/** External-browser code flow with S256 PKCE for a public native application. */
export async function createNativeOidcClient(config: OidcNativeClientConfig): Promise<OidcNativeClient> {
  const client = await operation('discovery', () => assembleOidcClient(config, true))
  return {
    startAuthorization: async input => ({ authorizationUrl: (await client.startAuthorization(input)).authorizationUrl }),
    finishAuthorization: callbackUrl => client.finishAuthorization(callbackUrl, undefined),
    refresh: client.refresh,
    revoke: client.revoke,
  }
}
