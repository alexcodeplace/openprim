import { PGlite } from '@electric-sql/pglite'
import { eq, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import { describe, expect, it } from 'vitest'
import { createPgliteClient } from '@openprim/db/pglite'
import { createOidcClient, type OidcAuthorizationTransaction } from './oidc-client.js'
import {
  betterAuthOidcMigrations, betterAuthOidcSchema, createBetterAuthOidc, oauthAccessToken, oauthClient, oauthConsent, oauthRefreshToken,
  pushSchema,
} from './oidc-provider-better-auth.js'
import { visitorOf } from './better-auth.test-kit.js'
import { baSession, platformAccounts, pushSchema as pushEngineSchema } from './engine-better-auth.js'

const issuer = 'https://identity.example/oidc'
const resource = 'https://identity.example/product-access'
const redirectUri = 'https://product.example/auth/callback'

const roles = { user: [] }

/** A client of Drizzle itself, without the transactions of `@openprim/db`. */
const plainClient = () => drizzle(new PGlite(), { schema: betterAuthOidcSchema }) as unknown as ReturnType<typeof createPgliteClient<typeof betterAuthOidcSchema>>

async function setup(reuseInterval = 0, operatorEnabled = false, db = createPgliteClient({ schema: betterAuthOidcSchema })) {
  // Twice, because hosts may run it again.
  await pushSchema(db)
  await pushSchema(db)
  let operatorSubject: string | undefined
  const reset = { token: '' }
  const auth = createBetterAuthOidc({
    db, baseURL: issuer, secret: 'isolated-oidc-provider-secret-1234567890abcdef', roles,
    disableSettingJwtHeader: true,
    sendResetPassword: async ({ token }) => { reset.token = token },
    ...(operatorEnabled ? { operatorSession: { authorizeSubject: async (subject: string): Promise<boolean> => subject === operatorSubject } } : {}),
    provider: {
      loginPage: 'https://identity.example/login',
      consentPage: 'https://identity.example/consent',
      scopes: ['openid', 'profile', 'email', 'offline_access', 'product:access', 'product:service'],
      resources: [{ identifier: resource, name: 'Product access', allowedScopes: ['openid', 'profile', 'email', 'offline_access', 'product:access', 'product:service'] }],
      enforcePerClientResources: true,
      clientRegistrationDefaultResources: [resource],
      clientPrivileges: () => true,
      refreshTokenReuseInterval: reuseInterval,
    },
  })
  const credentials = { email: 'owner@example.test', password: 'Password-123!' }
  const visitor = visitorOf(auth, { baseURL: issuer })
  const runtime = { visitor, handler: auth.handler, management: auth.management }
  const { userId } = await visitor.createUser(credentials)
  operatorSubject = userId
  await db.update(platformAccounts).set({ emailVerified: true }).where(eq(platformAccounts.id, userId))
  const session = await visitor.signIn(credentials)
  const headers = {
    origin: 'https://identity.example',
    cookie: '__Secure-platform.session_token=' + session.session,
    'content-type': 'application/json',
  }
  async function register(service = false) {
    const registered = await runtime.management.createClient({
      headers: new Headers(headers),
      body: {
        client_name: service ? 'Product service' : 'Product web',
        ...(service ? {} : { redirect_uris: [redirectUri] }),
        grant_types: service ? ['client_credentials'] : ['authorization_code', 'refresh_token'],
        scope: service ? 'product:service' : 'openid profile email offline_access product:access',
        ...(service ? { client_credentials_scopes: ['product:service'] } : {}),
        token_endpoint_auth_method: 'client_secret_basic',
        subject_type: 'public',
        skip_consent: true,
        require_pkce: !service,
      },
    })
    expect(registered.client_id).toBeTruthy()
    expect(registered.client_secret).toBeTruthy()
    const pending = new Map<string, OidcAuthorizationTransaction>()
    const client = await createOidcClient({
      issuer, clientId: registered.client_id, clientSecret: registered.client_secret!,
      redirectUri, resource, scopes: service ? ['product:service'] : ['openid', 'email', 'offline_access', 'product:access'],
      transactions: {
        async put(transaction) { pending.set(transaction.state, transaction) },
        async consume(state) { const transaction = pending.get(state) ?? null; pending.delete(state); return transaction },
      },
      fetch: async (input, init) => runtime.handler(new Request(input, init)),
    })
    return { client, registered }
  }
  const existingSessions = await db.select({ id: baSession.id }).from(baSession).orderBy(baSession.id)
  async function login(client: Awaited<ReturnType<typeof register>>['client']) {
    const { authorizationUrl, browserBinding } = await client.startAuthorization()
    const response = await runtime.handler(new Request(authorizationUrl, { headers }))
    return client.finishAuthorization(response.headers.get('location')!, browserBinding)
  }
  const post = (path: string, body: unknown) => runtime.handler(new Request(issuer + path, {
    method: 'POST', headers: { origin: 'https://identity.example', 'content-type': 'application/json' }, body: JSON.stringify(body),
  }))
  /** An opaque access token, which the provider keeps as a row of this session. */
  async function opaqueToken(clientId: string) {
    const now = new Date()
    await db.insert(oauthAccessToken).values({
      id: 'opaque', token: 'opaque-hash', clientId, sessionId: session.principal.sessionId, userId,
      expiresAt: new Date(now.getTime() + 3_600_000), createdAt: now, scopes: ['openid'],
    })
    return async () => (await db.select().from(oauthAccessToken).where(eq(oauthAccessToken.id, 'opaque')))[0]
  }
  return { db, runtime, userId, session, headers, register, existingSessions, reset, login, post, opaqueToken, credentials }
}

describe('maintained Better Auth OIDC composition', () => {
  it('serves actual provider discovery without exposing dynamic registration', async () => {
    const fixture = await setup()
    const response = await fixture.runtime.handler(new Request(issuer + '/.well-known/openid-configuration'))
    expect(response.status).toBe(200)
    const discovery = await response.json()
    expect(discovery).toMatchObject({
      issuer, authorization_endpoint: issuer + '/oauth2/authorize',
      token_endpoint: issuer + '/oauth2/token',
      code_challenge_methods_supported: ['S256'],
    })
    expect(discovery).not.toHaveProperty('registration_endpoint')
    const administration = await fixture.runtime.handler(new Request(issuer + '/admin/oauth2/create-client', {
      method: 'POST', headers: fixture.headers, body: JSON.stringify({ redirect_uris: [redirectUri] }),
    }))
    expect(administration.status).toBe(404)
  })

  it('composes real code/PKCE and distinguishes browser logout from explicit offline grant revocation', async () => {
    const fixture = await setup()
    const { client } = await fixture.register()
    const { authorizationUrl, browserBinding } = await client.startAuthorization()
    const response = await fixture.runtime.handler(new Request(authorizationUrl, { headers: fixture.headers }))
    expect(response.status).toBe(302)
    const location = response.headers.get('location')
    expect(location).toBeTruthy()
    const result = await client.finishAuthorization(location!, browserBinding)
    expect(result.identity).toMatchObject({ issuer, subject: fixture.userId, emailVerified: true })
    expect(await client.introspect(result.tokens.accessToken)).toMatchObject({ active: true, sub: fixture.userId })
    await fixture.runtime.visitor.signOut(fixture.session.session)
    expect(await client.introspect(result.tokens.accessToken)).toEqual({ active: false })
    expect(result.tokens.refreshToken).toBeTruthy()
    const offline = await client.refresh(result.tokens.refreshToken!)
    expect(await client.introspect(offline.accessToken)).toMatchObject({ active: true, sub: fixture.userId })
    expect(offline.refreshToken).toBeTruthy()
    await client.revoke(offline.refreshToken!, 'refresh_token')
    await expect(client.refresh(offline.refreshToken!)).rejects.toMatchObject({ code: 'oidc_authentication_failed', operation: 'refresh' })
  })

  it('uses a separately managed resource-scoped service grant without a user session', async () => {
    const fixture = await setup()
    const { client, registered } = await fixture.register(true)
    await fixture.runtime.visitor.signOut(fixture.session.session)
    const token = await client.clientCredentials()
    expect(await client.introspect(token.accessToken)).toMatchObject({
      active: true, client_id: registered.client_id, scope: 'product:service',
    })
  })
  it('rejects a rotated refresh token replay when the maintained reuse window is disabled', async () => {
    const fixture = await setup()
    const { client } = await fixture.register()
    const { authorizationUrl, browserBinding } = await client.startAuthorization()
    const response = await fixture.runtime.handler(new Request(authorizationUrl, { headers: fixture.headers }))
    const login = await client.finishAuthorization(response.headers.get('location')!, browserBinding)
    const rotated = await client.refresh(login.tokens.refreshToken!)
    expect(rotated.refreshToken).not.toBe(login.tokens.refreshToken)
    await expect(client.refresh(login.tokens.refreshToken!)).rejects.toMatchObject({ code: 'oidc_authentication_failed', operation: 'refresh' })
  })

  it('uses the maintained bounded response replay for a lost refresh response', async () => {
    const fixture = await setup(30)
    const { client } = await fixture.register()
    const { authorizationUrl, browserBinding } = await client.startAuthorization()
    const response = await fixture.runtime.handler(new Request(authorizationUrl, { headers: fixture.headers }))
    const login = await client.finishAuthorization(response.headers.get('location')!, browserBinding)
    const rotated = await client.refresh(login.tokens.refreshToken!)
    const retried = await client.refresh(login.tokens.refreshToken!)
    expect(retried.accessToken).toBe(rotated.accessToken)
    expect(retried.refreshToken).toBe(rotated.refreshToken)
    await client.revoke(rotated.refreshToken!, 'refresh_token')
    await expect(client.refresh(rotated.refreshToken!)).rejects.toMatchObject({ code: 'oidc_authentication_failed', operation: 'refresh' })
  })

  it('signing out also ends the access tokens of that session', async () => {
    const fixture = await setup()
    const { registered } = await fixture.register()
    const stored = await fixture.opaqueToken(registered.client_id)
    await fixture.runtime.visitor.signOut(fixture.session.session)
    expect((await stored())?.revoked).toBeInstanceOf(Date)
  })

  it('a password reset ends offline access that was granted before it', async () => {
    const fixture = await setup()
    const { client, registered } = await fixture.register()
    const { tokens } = await fixture.login(client)
    const stored = await fixture.opaqueToken(registered.client_id)
    expect((await fixture.post('/request-password-reset', { email: fixture.credentials.email })).status).toBe(200)
    expect((await fixture.post('/reset-password', { token: fixture.reset.token, newPassword: 'Recovered-123!' })).status).toBe(200)
    expect(await fixture.runtime.visitor.getSession(fixture.session.session)).toBeNull()
    expect(await stored()).toBeUndefined()
    await expect(client.refresh(tokens.refreshToken!)).rejects.toMatchObject({ code: 'oidc_authentication_failed', operation: 'refresh' })
  })

  it('endSessions ends offline access too, unless you keep the tokens', async () => {
    const fixture = await setup()
    const { client, registered } = await fixture.register()
    const { tokens } = await fixture.login(client)
    const stored = await fixture.opaqueToken(registered.client_id)
    await fixture.runtime.visitor.endSessions(fixture.userId, { keepTokens: true })
    expect(await fixture.runtime.visitor.getSession(fixture.session.session)).toBeNull()
    expect(await stored()).toMatchObject({ revoked: null })
    await fixture.runtime.visitor.endSessions(fixture.userId)
    expect(await stored()).toBeUndefined()
    await expect(client.refresh(tokens.refreshToken!)).rejects.toMatchObject({ code: 'oidc_authentication_failed', operation: 'refresh' })
  })

  it('a password reset ends the sessions even if the tokens cannot be ended', async () => {
    const fixture = await setup()
    await fixture.post('/request-password-reset', { email: fixture.credentials.email })
    await fixture.db.execute(sql.raw('ALTER TABLE oauth_access_token RENAME TO unavailable'))
    const response = await fixture.post('/reset-password', { token: fixture.reset.token, newPassword: 'Recovered-123!' })
    expect(response.status).toBeGreaterThanOrEqual(500)
    expect(await fixture.runtime.visitor.getSession(fixture.session.session)).toBeNull()
  })

  it('a password change signs everybody else out, whatever the client asked for', async () => {
    const fixture = await setup()
    const { client } = await fixture.register()
    const { tokens } = await fixture.login(client)
    const other = await fixture.runtime.visitor.signIn(fixture.credentials)
    const response = await fixture.runtime.handler(new Request(issuer + '/change-password', {
      method: 'POST', headers: fixture.headers,
      body: JSON.stringify({ currentPassword: fixture.credentials.password, newPassword: 'Changed-1234!', revokeOtherSessions: false }),
    }))
    expect(response.status).toBe(200)
    expect(await fixture.runtime.visitor.getSession(other.session)).toBeNull()
    await expect(client.refresh(tokens.refreshToken!)).rejects.toMatchObject({ code: 'oidc_authentication_failed', operation: 'refresh' })
    // The browser that made the change gets a new session.
    const cookie = response.headers.getSetCookie().find((value) => value.startsWith('__Secure-platform.session_token='))!
    const current = await fixture.runtime.handler(new Request(issuer + '/get-session', { headers: { cookie: cookie.split(';')[0]! } }))
    expect(await current.json()).toMatchObject({ user: { id: fixture.userId } })
  })

  it('refuses a password change with a wrong password and leaves the sessions alone', async () => {
    const fixture = await setup()
    const response = await fixture.post('/change-password', { currentPassword: 'wrong', newPassword: 'Changed-1234!' })
    expect(response.status).toBeGreaterThanOrEqual(400)
    expect(await fixture.runtime.visitor.getSession(fixture.session.session)).not.toBeNull()
  })

  it('upgrades tables of an earlier version, whose references kept a client from being deleted', async () => {
    const db = createPgliteClient({ schema: betterAuthOidcSchema })
    const earlier = betterAuthOidcMigrations.filter((statement) => statement.startsWith('CREATE'))
      .map((statement) => statement.includes('"oauth_client_resource"') ? statement : statement.replaceAll(' ON DELETE CASCADE', ''))
    await pushEngineSchema(db)
    for (const statement of earlier) await db.execute(sql.raw(statement))
    const blocking = async () => (await db.execute(sql`SELECT count(*)::int AS n FROM pg_constraint
      WHERE contype = 'f' AND confdeltype = 'a' AND conrelid::regclass::text IN ('oauth_refresh_token', 'oauth_access_token', 'oauth_consent')`)).rows[0]?.n
    expect(await blocking()).toBe(7)
    await pushSchema(db)
    await pushSchema(db)
    expect(await blocking()).toBe(0)
  })

  it('adds no second reference when Drizzle Kit gave the first one its own name', async () => {
    const db = createPgliteClient({ schema: betterAuthOidcSchema })
    await pushSchema(db)
    await db.execute(sql`ALTER TABLE oauth_consent RENAME CONSTRAINT "oauth_consent_userId_fkey" TO "oauth_consent_userId_platform_accounts_id_fk"`)
    await pushSchema(db)
    const { rows } = await db.execute(sql`SELECT conname FROM pg_constraint WHERE contype = 'f' AND conrelid = 'oauth_consent'::regclass ORDER BY 1`)
    expect(rows.map((row) => row.conname)).toEqual(['oauth_consent_clientId_fkey', 'oauth_consent_userId_platform_accounts_id_fk'])
  })

  it('deletes a client that has issued tokens, together with those tokens', async () => {
    const fixture = await setup()
    const { client, registered } = await fixture.register()
    await fixture.login(client)
    await fixture.opaqueToken(registered.client_id)
    await fixture.db.insert(oauthConsent).values({
      id: 'consent', clientId: registered.client_id, userId: fixture.userId, scopes: ['openid'], createdAt: new Date(), updatedAt: new Date(),
    })
    await fixture.runtime.management.deleteClient({ headers: new Headers(fixture.headers), body: { client_id: registered.client_id } })
    for (const table of [oauthClient, oauthRefreshToken, oauthAccessToken, oauthConsent]) {
      expect(await fixture.db.select().from(table)).toEqual([])
    }
  })

  it('refuses to start when nothing decides who may manage clients', async () => {
    const db = createPgliteClient({ schema: betterAuthOidcSchema })
    expect(() => createBetterAuthOidc({
      db, baseURL: issuer, secret: 'isolated-oidc-provider-secret-1234567890abcdef', roles,
      provider: { loginPage: '/login', consentPage: '/consent', scopes: ['openid'] } as never,
    })).toThrow('clientPrivileges is required')
  })

  it('denies operator session minting unless the host explicitly authorizes it', async () => {
    const fixture = await setup()
    await expect(fixture.runtime.management.withOperatorSession(fixture.userId, async () => undefined))
      .rejects.toMatchObject({ code: 'auth_operator_denied', operation: 'authorize' })
    expect(await fixture.db.select({ id: baSession.id }).from(baSession).orderBy(baSession.id)).toEqual(fixture.existingSessions)
  })

  it('uses a bounded maintained operator session for real management and cleans up only that session', async () => {
    const fixture = await setup(0, true)
    let ephemeralId = ''
    const clientId = await fixture.runtime.management.withOperatorSession(fixture.userId, async session => {
      ephemeralId = session.sessionId
      expect(session.expiresAt.getTime() - Date.now()).toBeGreaterThan(0)
      expect(session.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(60_000)
      const [stored] = await fixture.db.select().from(baSession).where(eq(baSession.id, session.sessionId))
      expect(stored?.expiresAt).toEqual(session.expiresAt)
      const client = await fixture.runtime.management.createClient({ headers: session.headers, body: {
        client_name: 'Audited operator client', redirect_uris: [redirectUri], grant_types: ['authorization_code'],
        scope: 'openid product:access', token_endpoint_auth_method: 'client_secret_basic', require_pkce: true,
      } })
      const [used] = await fixture.db.select().from(baSession).where(eq(baSession.id, session.sessionId))
      expect(used?.expiresAt).toEqual(session.expiresAt)
      return client.client_id
    })
    expect(clientId).toBeTruthy()
    expect(await fixture.db.select().from(baSession).where(eq(baSession.id, ephemeralId))).toEqual([])
    expect(await fixture.db.select({ id: baSession.id }).from(baSession).orderBy(baSession.id)).toEqual(fixture.existingSessions)
    expect(await fixture.runtime.visitor.getSession(fixture.session.session)).toMatchObject({ userId: fixture.userId })
  })

  it('cleans up an operator session when the bounded server callback fails', async () => {
    const fixture = await setup(0, true)
    let retainedHeaders: Headers | undefined
    await expect(fixture.runtime.management.withOperatorSession(fixture.userId, async session => {
      retainedHeaders = session.headers
      throw new Error('Synthetic operator failure')
    })).rejects.toThrow('Synthetic operator failure')
    expect(retainedHeaders?.has('cookie')).toBe(false)
    expect(await fixture.db.select({ id: baSession.id }).from(baSession).orderBy(baSession.id)).toEqual(fixture.existingSessions)
    await expect(fixture.runtime.management.withOperatorSession('not-the-proved-subject', async () => undefined))
      .rejects.toMatchObject({ code: 'auth_operator_denied' })
  })

  /** From now on the database refuses to delete a session. */
  async function keepSessions(db: Awaited<ReturnType<typeof setup>>['db']) {
    await db.execute(sql.raw(`CREATE FUNCTION keep_session() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic outage'; END $$`))
    await db.execute(sql.raw('CREATE TRIGGER keep_session BEFORE DELETE ON session FOR EACH ROW EXECUTE FUNCTION keep_session()'))
  }
  const newClient = () => ({
    redirect_uris: [redirectUri], grant_types: ['authorization_code' as const], scope: 'openid',
    token_endpoint_auth_method: 'client_secret_basic' as const, require_pkce: true,
  })

  it('hands over what the callback did when the operator session can not be deleted', async () => {
    const { runtime, userId, db } = await setup(0, true)
    await keepSessions(db)
    let kept: Headers | undefined
    const created = await runtime.management.withOperatorSession(userId, async ({ headers }) => {
      kept = headers
      return runtime.management.createClient({ headers, body: newClient() })
    })
    expect(created.client_secret).toBeTruthy()
    expect(kept?.has('cookie')).toBe(false)
    await expect(runtime.management.withOperatorSession(userId, async () => { throw new Error('Synthetic operator failure') }))
      .rejects.toThrow('Synthetic operator failure')
  })

  it.each([
    ['@openprim/db', () => createPgliteClient({ schema: betterAuthOidcSchema })], ['Drizzle', plainClient],
  ])('rolls everything back when the operator session can not be deleted inside a host transaction of %s', async (_name, client) => {
    const fixture = await setup(0, false, client())
    await keepSessions(fixture.db)
    await expect(fixture.db.transaction(async (tx) => {
      const runtime = createBetterAuthOidc({
        db: tx, baseURL: issuer, secret: 'isolated-oidc-provider-secret-1234567890abcdef', roles,
        operatorSession: { authorizeSubject: async (subject) => subject === fixture.userId },
        provider: { loginPage: '/login', consentPage: '/consent', scopes: ['openid'], clientPrivileges: () => true },
      })
      await runtime.management.withOperatorSession(fixture.userId, ({ headers }) =>
        runtime.management.createClient({ headers, body: newClient() }))
    })).rejects.toMatchObject({ code: 'auth_operator_unavailable', operation: 'cleanup' })
    expect(await fixture.db.select().from(oauthClient)).toEqual([])
    expect(await fixture.db.select({ id: baSession.id }).from(baSession).orderBy(baSession.id)).toEqual(fixture.existingSessions)
  })

  for (const rollback of [false, true]) {
    it(`composes real managed clients with an authentic host transaction (${rollback ? 'rollback' : 'commit'})`, async () => {
      const fixture = await setup()
      let clientId = ''
      const work = fixture.db.transaction(async tx => {
        const runtime = createBetterAuthOidc({
          db: tx, baseURL: issuer, secret: 'isolated-oidc-provider-secret-1234567890abcdef', roles,
          operatorSession: { authorizeSubject: async subject => subject === fixture.userId },
          provider: { loginPage: '/login', consentPage: '/consent', scopes: ['openid'], clientPrivileges: () => true },
        })
        clientId = await runtime.management.withOperatorSession(fixture.userId, async session => {
          const client = await runtime.management.createClient({ headers: session.headers, body: {
            client_name: 'Atomic managed client', redirect_uris: [redirectUri], grant_types: ['authorization_code'],
            scope: 'openid', token_endpoint_auth_method: 'client_secret_basic', require_pkce: true,
          } })
          return client.client_id
        })
        expect(await tx.select().from(oauthClient).where(eq(oauthClient.clientId, clientId))).toHaveLength(1)
        if (rollback) throw new Error('Synthetic outer rollback')
      })
      if (rollback) await expect(work).rejects.toThrow('Synthetic outer rollback')
      else await work
      expect(await fixture.db.select().from(oauthClient).where(eq(oauthClient.clientId, clientId))).toHaveLength(rollback ? 0 : 1)
      expect(await fixture.db.select({ id: baSession.id }).from(baSession).orderBy(baSession.id)).toEqual(fixture.existingSessions)
    })
  }

})
