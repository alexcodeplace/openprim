import { sql } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { createPgliteClient } from '@openprim/db/pglite'
import { EngineMismatchError, getSession } from './index.js'
import {
  betterAuthSchema,
  createBetterAuthEngine,
  createBetterAuthRuntime,
  pushSchema,
} from './engine-better-auth.js'

async function createDb() {
  const db = createPgliteClient({ schema: betterAuthSchema })
  await pushSchema(db)
  return db
}

async function setupBetterAuth() {
  const db = await createDb()
  const engine = createBetterAuthEngine({ db, secret: 'better-auth-test-secret', baseURL: 'http://localhost' })
  return { db, engine }
}

describe('createBetterAuthEngine', () => {
  it('asks the limiter before it looks at the password, with the email in lower case', async () => {
    const db = await createDb()
    let allowed = true
    const rateLimit = vi.fn(async () => ({ allowed }))
    const engine = createBetterAuthEngine({ db, secret: 'better-auth-test-secret', baseURL: 'http://localhost', rateLimit })
    await engine.createUser({ email: 'limit@example.com', password: 'Password1!' })
    await expect(engine.signIn({ email: 'Limit@Example.com', password: 'Password1!' })).resolves.toMatchObject({ principal: {} })
    expect(rateLimit).toHaveBeenLastCalledWith('auth.login', 'limit@example.com')
    const sessions = async () => (await db.select().from(betterAuthSchema.baSession)).length
    const before = await sessions()
    allowed = false
    for (const password of ['Password1!', 'wrong']) {
      await expect(engine.signIn({ email: 'limit@example.com', password })).rejects.toMatchObject({ name: 'RateLimitedError', scope: 'auth.login' })
    }
    expect(await sessions()).toBe(before)
    rateLimit.mockRejectedValueOnce(new Error('limiter is away'))
    await expect(engine.signIn({ email: 'limit@example.com', password: 'Password1!' })).rejects.toThrow('limiter is away')
  })

  it('asks the limiter once for each sign-in through the handler, too', async () => {
    let allowed = true
    const rateLimit = vi.fn(async () => ({ allowed }))
    const runtime = createBetterAuthRuntime({ db: await createDb(), secret: 'better-auth-test-secret', baseURL: 'http://localhost', rateLimit })
    await runtime.engine.createUser({ email: 'limit@example.com', password: 'Password1!' })
    const signIn = async (body: unknown) => {
      const response = await runtime.handler(new Request('http://localhost/api/auth/sign-in/email', {
        method: 'POST', headers: { origin: 'http://localhost', 'content-type': 'application/json' }, body: JSON.stringify(body),
      }))
      return [response.status, response.headers.has('set-cookie')]
    }
    expect(await signIn({ email: 'Limit@Example.com', password: 'Password1!' })).toEqual([200, true])
    expect(rateLimit.mock.calls).toEqual([['auth.login', 'limit@example.com']])
    allowed = false
    expect(await signIn({ email: 'limit@example.com', password: 'Password1!' })).toEqual([429, false])
    expect(await signIn({ email: ['limit@example.com'], password: 'Password1!' })).toEqual([400, false])
    expect(rateLimit).toHaveBeenCalledTimes(2)
  })

  it('has no session when it ends while Better Auth extends it', async () => {
    const { db, engine } = await setupBetterAuth()
    await engine.createUser({ email: 'ends@example.com', password: 'Password1!' })
    const { accessToken } = await engine.signIn({ email: 'ends@example.com', password: 'Password1!' })
    // Old enough to be extended, and the update finds no row, as when a sign-out was faster.
    await db.execute(sql`UPDATE session SET "expiresAt" = now() + interval '3 days'`)
    await db.execute(sql.raw('CREATE FUNCTION ended() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$'))
    await db.execute(sql.raw('CREATE TRIGGER ended BEFORE UPDATE ON session FOR EACH ROW EXECUTE FUNCTION ended()'))
    await expect(getSession({ authorization: `Bearer ${accessToken}` }, engine)).resolves.toBeNull()
    await expect(engine.refresh(accessToken)).resolves.toBeNull()
  })

  it('getSession tells a database that fails from a visitor who is not signed in', async () => {
    const { db, engine } = await setupBetterAuth()
    await engine.createUser({ email: 'outage@example.com', password: 'Password1!' })
    const { accessToken } = await engine.signIn({ email: 'outage@example.com', password: 'Password1!' })
    const visit = (token: string) => getSession({ authorization: `Bearer ${token}` }, engine)
    const garbage = ['x', '%', '%E0%A4%A', 'a.b', 'a.b.c', 'é', '=', '"', ',', 'a; b=c', `${accessToken}x`, accessToken.replace(/.\./, '.'), 'x'.repeat(9000)]
    for (const token of garbage) await expect(visit(token), token.slice(0, 40)).resolves.toBeNull()
    await expect(visit(accessToken)).resolves.toMatchObject({ sessionId: expect.any(String) })
    await db.execute(sql`ALTER TABLE session RENAME TO session_away`)
    await expect(visit(accessToken)).rejects.toMatchObject({ code: 'AUTH_SESSION_CHECK_FAILED' })
    for (const token of garbage) await expect(visit(token), token.slice(0, 40)).resolves.toBeNull()
  })

  it('throws EngineMismatchError for verifyPassword and setPassword; refresh uses sessionCookieName', async () => {
    const { engine } = await setupBetterAuth()
    await expect(engine.verifyPassword('pass', 'hash')).rejects.toBeInstanceOf(EngineMismatchError)
    await expect(engine.verifyPassword('pass', 'hash')).rejects.toThrow(
      'verifyPassword not supported by engine-better-auth — route credentials through the better-auth sign-in handler',
    )
    await expect(engine.setPassword('user-id', 'new-pass')).rejects.toBeInstanceOf(EngineMismatchError)
    await expect(engine.setPassword('user-id', 'new-pass')).rejects.toThrow(
      'setPassword not supported by engine-better-auth — use the better-auth change-password handler',
    )

    const db = await createDb()
    const prefixedEngine = createBetterAuthEngine({
      db,
      secret: 'better-auth-test-secret',
      cookiePrefix: 'myapp',
      baseURL: 'https://club.example',
    })
    await prefixedEngine.createUser({ email: 'prefix@example.com', password: 'Password1!' })
    const signedIn = await prefixedEngine.signIn({ email: 'prefix@example.com', password: 'Password1!' })
    await expect(prefixedEngine.refresh(signedIn.accessToken)).resolves.toMatchObject({
      principal: { userId: expect.any(String) },
      accessToken: signedIn.accessToken,
    })
  })

  it('satisfies sign-in → verifySession → getSession (not wire-compatible with engine-custom)', async () => {
    const { engine } = await setupBetterAuth()
    await engine.createUser({ email: 'ba@example.com', password: 'Password1!' })
    const signedIn = await engine.signIn({ email: 'ba@example.com', password: 'Password1!' })
    const principal = await engine.verifySession(signedIn.accessToken)
    expect(principal?.userId).toBeTruthy()
    await expect(
      getSession(
        new Headers({ cookie: `platform.session_token=${signedIn.accessToken}` }),
        engine,
        { accessCookieName: 'platform.session_token' },
      ),
    ).resolves.toMatchObject({ userId: principal!.userId })
  })

  it.each([
    [{ secret: '' }, 'secret must be set'],
    [{ secret: undefined as unknown as string }, 'secret must be set'],
    [{ baseURL: undefined as unknown as string }, 'baseURL must be'],
    [{ baseURL: '/api/auth' }, 'baseURL must be'],
  ])('refuses to start with %j', async (override, message) => {
    const db = await createDb()
    expect(() => createBetterAuthEngine({ db, secret: 'better-auth-test-secret', baseURL: 'http://localhost', ...override })).toThrow(message)
  })

  it('refresh accepts the refresh token that signIn returned', async () => {
    const { engine } = await setupBetterAuth()
    await engine.createUser({ email: 'round@example.com', password: 'Password1!' })
    const { principal, refreshToken } = await engine.signIn({ email: 'round@example.com', password: 'Password1!' })
    await expect(engine.refresh(refreshToken!)).resolves.toMatchObject({ principal })
  })

  it('a password reset ends the sessions that were open before it', async () => {
    const db = await createDb()
    let token = ''
    const { engine, handler } = createBetterAuthRuntime({
      db, secret: 'better-auth-test-secret', baseURL: 'http://localhost',
      sendResetPassword: async (input) => { token = input.token },
    })
    const post = (path: string, body: unknown) => handler(new Request(`http://localhost/api/auth${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost' }, body: JSON.stringify(body),
    }))
    await engine.createUser({ email: 'reset@example.com', password: 'Attacker1!' })
    const before = await engine.signIn({ email: 'reset@example.com', password: 'Attacker1!' })
    expect((await post('/request-password-reset', { email: 'reset@example.com' })).status).toBe(200)
    expect((await post('/reset-password', { token, newPassword: 'Recovered1!' })).status).toBe(200)
    await expect(engine.verifySession(before.accessToken)).resolves.toBeNull()
    await expect(engine.signIn({ email: 'reset@example.com', password: 'Recovered1!' })).resolves.toMatchObject({ principal: { userId: before.principal.userId } })
  })

  it('ends every session of one user, and hands the rest to endTokens, also on a reset and a new password', async () => {
    const db = await createDb()
    let token = ''
    const endTokens = vi.fn(async () => {})
    const { engine, handler } = createBetterAuthRuntime({
      db, secret: 'better-auth-test-secret', baseURL: 'http://localhost', endTokens,
      sendResetPassword: async (input) => { token = input.token },
    })
    const post = async (path: string, body: unknown, session = '') => (await handler(new Request(`http://localhost/api/auth${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost', cookie: `platform.session_token=${session}` }, body: JSON.stringify(body),
    }))).status
    const signIn = (email: string, password = 'Password1!') => engine.signIn({ email, password })
    for (const email of ['ann@example.com', 'bob@example.com']) await engine.createUser({ email, password: 'Password1!' })
    const devices = [await signIn('ann@example.com'), await signIn('ann@example.com')]
    const bob = await signIn('bob@example.com')
    const { userId } = devices[0]!.principal

    await engine.endSessions(userId, { keepTokens: true })
    for (const { accessToken } of devices) expect(await engine.verifySession(accessToken)).toBeNull()
    expect(endTokens).not.toHaveBeenCalled()
    await engine.endSessions(userId)
    expect(endTokens.mock.calls).toEqual([[db, userId]])

    const again = await signIn('ann@example.com')
    expect(await post('/change-password', { currentPassword: 'Password1!', newPassword: 'Changed1!' }, again.accessToken)).toBe(200)
    expect(endTokens).toHaveBeenCalledTimes(2)
    expect(await post('/request-password-reset', { email: 'ann@example.com' })).toBe(200)
    expect(await post('/reset-password', { token, newPassword: 'Recovered1!' })).toBe(200)
    expect(endTokens).toHaveBeenCalledTimes(3)
    expect(await engine.verifySession(bob.accessToken)).toEqual(bob.principal)
  })

  it('signOut actually revokes the session; createUser rejects roles instead of silently dropping them', async () => {
    const { engine } = await setupBetterAuth()
    await engine.createUser({ email: 'so@example.com', password: 'Password1!' })
    const signIn = await engine.signIn({ email: 'so@example.com', password: 'Password1!' })
    await expect(engine.verifySession(signIn.accessToken)).resolves.not.toBeNull()

    await engine.signOut(signIn.principal.sessionId)
    await expect(engine.verifySession(signIn.accessToken)).resolves.toBeNull()

    await expect(
      engine.createUser({ email: 'roles@example.com', password: 'Password1!', roles: ['admin'] }),
    ).rejects.toBeInstanceOf(EngineMismatchError)
  })
})

describe('createBetterAuthRuntime', () => {
  it('mounts the standard Better Auth handler while preserving the AuthEngine seam with optional GitHub config', async () => {
    const db = await createDb()
    const verificationEmails: Array<{ email: string; url: string; token: string }> = []
    const runtime = createBetterAuthRuntime({
      db,
      secret: 'better-auth-test-secret',
      baseURL: 'http://localhost',
      verificationCallbackURL: 'http://localhost/club/',
      async sendVerificationEmail(input) {
        verificationEmails.push(input)
      },
      github: {
        clientId: 'github-client-id',
        clientSecret: 'github-client-secret',
      },
    })

    await runtime.engine.createUser({ email: 'runtime@example.com', password: 'Password1!' })
    expect(verificationEmails).toHaveLength(1)
    expect(verificationEmails[0]).toMatchObject({ email: 'runtime@example.com' })
    expect(verificationEmails[0]!.url).toContain('/verify-email?token=')
    expect(verificationEmails[0]!.url).toContain('callbackURL=http%3A%2F%2Flocalhost%2Fclub%2F')
    const signedIn = await runtime.engine.signIn({
      email: 'runtime@example.com',
      password: 'Password1!',
    })
    await expect(runtime.engine.verifySession(signedIn.accessToken)).resolves.toMatchObject({
      userId: expect.any(String),
    })

    const response = await runtime.handler(
      new Request('http://localhost/api/auth/get-session', { method: 'GET' }),
    )
    expect(response).toBeInstanceOf(Response)
    expect(response.status).toBe(200)
  })
})

const HTTPS_ORIGIN = 'https://club.example'
const HTTPS_COOKIE = '__Secure-club.session_token'
const SYNTHETIC_SECRET = 'synthetic-auth-secret-matching-retained-key-20261007'
const SYNTHETIC_NEW_SECRET = 'synthetic-auth-secret-incompatible-with-retained-key-20261007'
const SYNTHETIC_LOGIN = { email: 'jwt-header@example.com', password: 'SyntheticPassword1!' }

function sessionRequest(path: string, token?: string) {
  return new Request(`${HTTPS_ORIGIN}/api/auth/${path}`, {
    headers: token ? { cookie: `${HTTPS_COOKIE}=${token}` } : {},
  })
}

async function verifySyntheticJwt(token: string, runtime: ReturnType<typeof createBetterAuthRuntime>, userId: string, lifetime = 15 * 60) {
  const jwksResponse = await runtime.handler(sessionRequest('jwks'))
  expect(jwksResponse.status).toBe(200)
  const { keys } = await jwksResponse.json() as { keys: Array<JsonWebKey & { kid: string }> }
  const parts = token.split('.')
  expect(parts).toHaveLength(3)
  const decode = (part: string) => Uint8Array.from(atob(part.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
  const header = JSON.parse(new TextDecoder().decode(decode(parts[0]!))) as { alg: string; kid: string }
  expect(header.alg).toBe('EdDSA')
  const jwk = keys.find(key => key.kid === header.kid)
  expect(jwk).toBeDefined()
  const key = await crypto.subtle.importKey('jwk', jwk!, 'Ed25519', false, ['verify'])
  expect(await crypto.subtle.verify('Ed25519', key, decode(parts[2]!), new TextEncoder().encode(`${parts[0]}.${parts[1]}`))).toBe(true)
  const claims = JSON.parse(new TextDecoder().decode(decode(parts[1]!))) as {
    sub: string; iss: string; aud: string; iat: number; exp: number
  }
  expect(claims.sub).toBe(userId)
  expect(claims.iss).toBe(HTTPS_ORIGIN)
  expect(claims.aud).toBe(HTTPS_ORIGIN)
  expect(claims.exp - claims.iat).toBe(lifetime)
  const now = Math.floor(Date.now() / 1000)
  expect(claims.iat).toBeLessThanOrEqual(now)
  expect(claims.iat).toBeGreaterThanOrEqual(now - 30)
  expect(claims.exp).toBeGreaterThan(now)
}

describe('the lifetime of a JWT', () => {
  const options = { secret: SYNTHETIC_SECRET, baseURL: HTTPS_ORIGIN, cookiePrefix: 'club' }

  it('is what the app says, and the session outlives it', async () => {
    const runtime = createBetterAuthRuntime({ ...options, db: await createDb(), jwtExpiresInSeconds: 3600 })
    await runtime.engine.createUser(SYNTHETIC_LOGIN)
    const { accessToken, principal } = await runtime.engine.signIn(SYNTHETIC_LOGIN)
    const response = await runtime.handler(sessionRequest('get-session', accessToken))
    const { session } = await response.json() as { session: { expiresAt: string } }
    expect(new Date(session.expiresAt).getTime() - Date.now()).toBeGreaterThan(6 * 24 * 60 * 60 * 1000)
    await verifySyntheticJwt(response.headers.get('set-auth-jwt')!, runtime, principal.userId, 3600)
    const { token } = await (await runtime.handler(sessionRequest('token', accessToken))).json() as { token: string }
    await verifySyntheticJwt(token, runtime, principal.userId, 3600)
  })

  it('ends early when its key is deleted, and the session goes on', async () => {
    const db = await createDb()
    const runtime = createBetterAuthRuntime({ ...options, db })
    await runtime.engine.createUser(SYNTHETIC_LOGIN)
    const { accessToken, principal } = await runtime.engine.signIn(SYNTHETIC_LOGIN)
    const jwt = async () => (await (await runtime.handler(sessionRequest('token', accessToken))).json() as { token: string }).token
    const before = await jwt()
    // An expired key is still published, so only deleting it ends the JWTs that it signed.
    await db.execute(sql`UPDATE jwks SET "expiresAt" = now() - interval '1 day'`)
    await verifySyntheticJwt(before, runtime, principal.userId)
    await db.execute(sql`DELETE FROM jwks`)
    await verifySyntheticJwt(await jwt(), runtime, principal.userId)
    await expect(verifySyntheticJwt(before, runtime, principal.userId)).rejects.toThrow()
    await expect(runtime.engine.verifySession(accessToken)).resolves.toEqual(principal)
  })

  it('comes from /token, where a 401 can be an outage, and /get-session tells which', async () => {
    const db = await createDb()
    const runtime = createBetterAuthRuntime({ ...options, db })
    await runtime.engine.createUser(SYNTHETIC_LOGIN)
    const { accessToken, principal } = await runtime.engine.signIn(SYNTHETIC_LOGIN)
    const status = async (path: string) => (await runtime.handler(sessionRequest(path, accessToken))).status
    await db.execute(sql`ALTER TABLE session RENAME TO session_away`)
    expect([await status('token'), await status('get-session')]).toEqual([401, 500])
    await db.execute(sql`ALTER TABLE session_away RENAME TO session`)
    await runtime.engine.signOut(principal.sessionId)
    expect([await status('token'), await status('get-session')]).toEqual([401, 200])
    expect(await (await runtime.handler(sessionRequest('get-session', accessToken))).json()).toBeNull()
  })

  it.each([0, -1, 1.5, NaN, Infinity, '30d' as never])('can not be %s', async (jwtExpiresInSeconds) => {
    const db = await createDb()
    expect(() => createBetterAuthRuntime({ ...options, db, jwtExpiresInSeconds })).toThrow('jwtExpiresInSeconds must be')
  })
})

describe('automatic session JWT header control — actual Better Auth HTTPS/PGlite', () => {
  it.each([undefined, false, true])('matching key with disableSettingJwtHeader=%s preserves authenticated cookie flows and explicit JWTs', async disableSettingJwtHeader => {
    const db = await createDb()
    const runtime = createBetterAuthRuntime({
      db, secret: SYNTHETIC_SECRET, baseURL: HTTPS_ORIGIN, cookiePrefix: 'club',
      ...(disableSettingJwtHeader === undefined ? {} : { disableSettingJwtHeader }),
    })
    await runtime.engine.createUser(SYNTHETIC_LOGIN)
    const login = await runtime.engine.signIn(SYNTHETIC_LOGIN)
    await expect(runtime.engine.verifySession(login.accessToken)).resolves.toEqual(login.principal)
    await expect(getSession(new Headers({ cookie: `${HTTPS_COOKIE}=${login.accessToken}` }), runtime.engine, {
      accessCookieName: HTTPS_COOKIE,
    })).resolves.toEqual(login.principal)
    await expect(runtime.engine.refresh(login.accessToken)).resolves.toMatchObject({
      principal: login.principal, accessToken: login.accessToken,
    })
    const session = await runtime.handler(sessionRequest('get-session', login.accessToken))
    expect(session.status).toBe(200)
    expect(await session.json()).toMatchObject({ user: { id: login.principal.userId } })
    const automaticJwt = session.headers.get('set-auth-jwt')
    if (disableSettingJwtHeader) expect(automaticJwt).toBeNull()
    else {
      expect(automaticJwt).toBeTruthy()
      await verifySyntheticJwt(automaticJwt!, runtime, login.principal.userId)
    }
    const explicit = await runtime.handler(sessionRequest('token', login.accessToken))
    expect(explicit.status).toBe(200)
    const { token } = await explicit.json() as { token: string }
    await verifySyntheticJwt(token, runtime, login.principal.userId)
    await runtime.engine.signOut(login.principal.sessionId)
    await expect(runtime.engine.verifySession(login.accessToken)).resolves.toBeNull()
    await expect(runtime.engine.refresh(login.accessToken)).resolves.toBeNull()
    expect((await runtime.handler(sessionRequest('token', login.accessToken))).status).toBe(401)
  }, 30_000)

  it('retains old-secret encrypted JWKS: default fails after password/session creation, true restores cookies and explicit token fails closed', async () => {
    const db = await createDb()
    const config = { db, secret: SYNTHETIC_SECRET, baseURL: HTTPS_ORIGIN, cookiePrefix: 'club' }
    const original = createBetterAuthRuntime(config)
    await original.engine.createUser(SYNTHETIC_LOGIN)
    const seed = await original.engine.signIn(SYNTHETIC_LOGIN)
    await original.engine.signOut(seed.principal.sessionId)
    const identityBefore = await db.select().from(betterAuthSchema.platformAccounts)
    const credentialsBefore = await db.select().from(betterAuthSchema.baAccount)
    const keysBefore = await db.select().from(betterAuthSchema.baJwks)
    expect(keysBefore).toHaveLength(1)
    expect(keysBefore[0]!.privateKey).not.toBe(keysBefore[0]!.publicKey)
    const publicJwksBefore = await (await original.handler(sessionRequest('jwks'))).json()
    const changed = createBetterAuthRuntime({ ...config, secret: SYNTHETIC_NEW_SECRET })
    const sessionsBefore = await db.select().from(betterAuthSchema.baSession)
    await expect(changed.engine.signIn(SYNTHETIC_LOGIN)).rejects.toThrow(/Failed to decrypt private key/)
    expect(await db.select().from(betterAuthSchema.baSession)).toHaveLength(sessionsBefore.length + 1)

    const restored = createBetterAuthRuntime({
      ...config, secret: SYNTHETIC_NEW_SECRET, disableSettingJwtHeader: true,
    })
    const login = await restored.engine.signIn(SYNTHETIC_LOGIN)
    await expect(restored.engine.verifySession(login.accessToken)).resolves.toEqual(login.principal)
    await expect(restored.engine.refresh(login.accessToken)).resolves.toMatchObject({ principal: login.principal })
    const session = await restored.handler(sessionRequest('get-session', login.accessToken))
    expect(session.status).toBe(200)
    expect(await session.json()).toMatchObject({ user: { id: login.principal.userId } })
    expect(session.headers.get('set-auth-jwt')).toBeNull()
    const explicit = await restored.handler(sessionRequest('token', login.accessToken))
    expect(explicit.status).toBe(500)
    expect(await explicit.text()).not.toContain('"token"')
    expect(await (await restored.handler(sessionRequest('jwks'))).json()).toEqual(publicJwksBefore)
    await restored.engine.signOut(login.principal.sessionId)
    await expect(restored.engine.verifySession(login.accessToken)).resolves.toBeNull()
    await expect(restored.engine.refresh(login.accessToken)).resolves.toBeNull()
    expect(await db.select().from(betterAuthSchema.platformAccounts)).toEqual(identityBefore)
    expect(await db.select().from(betterAuthSchema.baAccount)).toEqual(credentialsBefore)
    expect(await db.select().from(betterAuthSchema.baJwks)).toEqual(keysBefore)
  }, 30_000)

  it('header suppression keeps wrong passwords, missing users and invalid/expired/revoked cookies denied', async () => {
    const db = await createDb()
    const runtime = createBetterAuthRuntime({
      db, secret: SYNTHETIC_SECRET, baseURL: HTTPS_ORIGIN, cookiePrefix: 'club',
      disableSettingJwtHeader: true,
    })
    await runtime.engine.createUser(SYNTHETIC_LOGIN)
    const sessionsBeforeDeniedCredentials = await db.select().from(betterAuthSchema.baSession)
    await expect(runtime.engine.signIn({ ...SYNTHETIC_LOGIN, password: 'WrongPassword1!' })).rejects.toMatchObject({
      statusCode: 401, body: { code: 'INVALID_EMAIL_OR_PASSWORD' },
    })
    await expect(runtime.engine.signIn({ ...SYNTHETIC_LOGIN, email: 'missing@example.com' })).rejects.toMatchObject({
      statusCode: 401, body: { code: 'INVALID_EMAIL_OR_PASSWORD' },
    })
    expect(await db.select().from(betterAuthSchema.baSession)).toEqual(sessionsBeforeDeniedCredentials)
    const login = await runtime.engine.signIn(SYNTHETIC_LOGIN)
    const tampered = `${login.accessToken[0] === 'a' ? 'b' : 'a'}${login.accessToken.slice(1)}`
    for (const cookie of [tampered, 'garbage', '']) {
      await expect(runtime.engine.verifySession(cookie)).resolves.toBeNull()
      await expect(runtime.engine.refresh(cookie)).resolves.toBeNull()
      expect((await runtime.handler(sessionRequest('token', cookie))).status).toBe(401)
    }
    await db.execute(sql`UPDATE session SET "expiresAt" = NOW() - INTERVAL '1 day' WHERE id = ${login.principal.sessionId}`)
    await expect(runtime.engine.verifySession(login.accessToken)).resolves.toBeNull()
    await expect(runtime.engine.refresh(login.accessToken)).resolves.toBeNull()
    expect((await runtime.handler(sessionRequest('token', login.accessToken))).status).toBe(401)
    expect((await runtime.handler(sessionRequest('token'))).status).toBe(401)
    const fresh = await runtime.engine.signIn(SYNTHETIC_LOGIN)
    await runtime.engine.signOut(fresh.principal.sessionId)
    await expect(runtime.engine.verifySession(fresh.accessToken)).resolves.toBeNull()
    expect((await runtime.handler(sessionRequest('token', fresh.accessToken))).status).toBe(401)
  }, 30_000)
})
