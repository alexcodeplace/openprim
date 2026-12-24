import { sql } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { pglite } from '@openprim/db/pglite'
import { limitVisitors } from '@openprim/util/rate-limit'
import { visitorOf } from './better-auth.test-kit.js'
import { betterAuthSchema, createBetterAuth, pushSchema, type BetterAuthConfig } from './engine-better-auth.js'

async function createDb() {
  const db = pglite(betterAuthSchema)
  await pushSchema(db)
  return db
}

const roles = { user: ['content.read'], admin: ['users.manage'] }

function start(config: Omit<BetterAuthConfig<typeof roles>, 'roles'>) {
  const auth = createBetterAuth({ ...config, roles })
  return { auth, handler: auth.handler, visitor: visitorOf(auth, config) }
}

async function setup() {
  const db = await createDb()
  return { db, ...start({ db, secret: 'better-auth-test-secret', baseURL: 'http://localhost' }) }
}

it.each(['platform_accounts', 'session', 'account', 'verification', 'jwks'])('pushSchema notices a table %s that is not ours', async (name) => {
  const db = pglite(betterAuthSchema)
  await db.execute(sql.raw(`CREATE TABLE ${name} (id text PRIMARY KEY, note text)`))
  await expect(pushSchema(db)).rejects.toMatchObject({ cause: { code: '42703' } })
  await db.$client.close()
})

describe('createBetterAuth', () => {
  it('signs in, stays signed in and signs out, with the cookies of Better Auth', async () => {
    const { auth, db, visitor } = await setup()
    const { userId } = await visitor.createUser({ email: 'ann@example.com', password: 'Password1!' })
    const answer = new Headers()
    const ann = { userId, sessionId: expect.any(String), roles: ['user'], capabilities: ['content.read'] }
    expect(await auth.signIn(visitor.request('POST'), { email: 'ann@example.com', password: 'Password1!' }, answer)).toEqual(ann)
    expect(answer.getSetCookie().join()).toMatch(/platform\.session_token=[^;]+;.*HttpOnly/)
    expect(answer.get('cache-control')).toBe('private, no-store')

    const { session } = await visitor.signIn({ email: 'ann@example.com', password: 'Password1!' })
    const quiet = new Headers()
    expect(await auth.require(visitor.request('POST', session), 'user', quiet)).toEqual(ann)
    expect(quiet.getSetCookie()).toEqual([])
    await expect(auth.require(visitor.request('GET', session), 'admin', quiet)).rejects.toMatchObject({ name: 'RoleDeniedError' })
    await expect(auth.require(visitor.request('GET'), 'user', quiet)).rejects.toMatchObject({ name: 'InvalidSessionError' })

    // Better Auth extends a session once a day. Its new cookie has to reach the browser.
    await db.execute(sql`UPDATE session SET "expiresAt" = now() + interval '3 days'`)
    const extended = new Headers()
    expect(await visitor.getSession(session, extended)).toEqual(ann)
    expect(extended.getSetCookie().join()).toContain('platform.session_token=')

    const out = new Headers()
    await visitor.signOut(session, out)
    expect(out.getSetCookie().join()).toMatch(/platform\.session_token=;.*Max-Age=0/)
    expect(await visitor.getSession(session)).toBeNull()
  })

  it('refuses what another website asks for, and lets everybody read', async () => {
    const { auth, visitor } = await setup()
    await visitor.createUser({ email: 'ann@example.com', password: 'Password1!' })
    const { session } = await visitor.signIn({ email: 'ann@example.com', password: 'Password1!' })
    const from = (method: string) => {
      const request = visitor.request(method, session)
      request.headers.set('origin', 'https://other.example')
      return request
    }
    const answer = new Headers()
    const refused = { publicError: { code: 'WRONG_ORIGIN', status: 403 } }
    await expect(auth.signIn(from('POST'), { email: 'ann@example.com', password: 'Password1!' }, answer)).rejects.toMatchObject(refused)
    await expect(auth.require(from('DELETE'), 'user', answer)).rejects.toMatchObject(refused)
    await expect(auth.signOut(from('POST'), answer)).rejects.toMatchObject(refused)
    expect([...answer]).toEqual([])
    expect(await auth.getSession(from('GET'), answer)).not.toBeNull()
  })

  it('asks you for the roles', async () => {
    const db = await createDb()
    const getRoles = vi.fn(async (): Promise<string[]> => ['admin'])
    const { visitor } = start({ db, secret: 'better-auth-test-secret', baseURL: 'http://localhost', getRoles })
    const { userId } = await visitor.createUser({ email: 'ann@example.com', password: 'Password1!' })
    const { principal, session } = await visitor.signIn({ email: 'ann@example.com', password: 'Password1!' })
    expect(principal).toMatchObject({ roles: ['user', 'admin'], capabilities: ['content.read', 'users.manage'] })
    expect(getRoles).toHaveBeenCalledWith(userId)
    getRoles.mockResolvedValue([])
    expect(await visitor.getSession(session)).toMatchObject({ roles: [], capabilities: [] })
  })

  it('takes the cookies back when the database is away, and says that the session may go on', async () => {
    const { db, visitor } = await setup()
    await visitor.createUser({ email: 'ann@example.com', password: 'Password1!' })
    const { session } = await visitor.signIn({ email: 'ann@example.com', password: 'Password1!' })
    await db.execute(sql`ALTER TABLE session RENAME TO session_away`)
    const answer = new Headers()
    await expect(visitor.signOut(session, answer)).rejects.toMatchObject({ code: 'AUTH_SESSION_CHECK_FAILED' })
    expect(answer.getSetCookie().join()).toMatch(/platform\.session_token=;.*Max-Age=0/)
  })

  it('says that an address is taken', async () => {
    const { visitor } = await setup()
    await visitor.createUser({ email: 'ann@example.com', password: 'Password1!' })
    await expect(visitor.createUser({ email: 'ann@example.com', password: 'Password1!' })).rejects.toMatchObject({ code: 'AUTH_EMAIL_TAKEN' })
  })

  it('asks the limiter before it looks at the password, with the email in lower case', async () => {
    const db = await createDb()
    let success = true
    let ip = '192.0.2.1'
    const limit = vi.fn(async (_attempt: { key: string }) => ({ success }))
    const { visitor } = start({ db, secret: 'better-auth-test-secret', baseURL: 'http://localhost', rateLimit: { limit }, visitorLimit: limitVisitors({ limit }, () => ip) })
    await visitor.createUser({ email: 'limit@example.com', password: 'Password1!' })
    await visitor.signIn({ email: 'Limit@Example.com', password: 'Password1!' })
    expect(limit.mock.calls).toEqual([[{ key: 'auth:login:visitor:192.0.2.1' }], [{ key: 'auth:login:email:limit@example.com' }]])
    const sessions = async () => (await db.select().from(betterAuthSchema.baSession)).length
    const before = await sessions()
    success = false
    for (const password of ['Password1!', 'wrong']) {
      await expect(visitor.signIn({ email: 'limit@example.com', password })).rejects.toMatchObject({ name: 'RateLimitedError' })
    }
    expect(limit).toHaveBeenLastCalledWith({ key: 'auth:login:visitor:192.0.2.1' })
    ip = '2001:db8:1:2::7'
    limit.mockResolvedValueOnce({ success: true })
    await expect(visitor.signIn({ email: 'limit@example.com', password: 'Password1!' })).rejects.toMatchObject({ name: 'RateLimitedError' })
    expect(limit.mock.calls.slice(-2)).toEqual([[{ key: 'auth:login:visitor:2001:db8:1:2::/64' }], [{ key: 'auth:login:email:limit@example.com' }]])
    expect(await sessions()).toBe(before)
    limit.mockRejectedValueOnce(new Error('limiter is away'))
    await expect(visitor.signIn({ email: 'limit@example.com', password: 'Password1!' })).rejects.toThrow('limiter is away')
  })

  it('asks the limiter once for each sign-in through the handler, too', async () => {
    let success = true
    const limit = vi.fn(async (_attempt: { key: string }) => ({ success }))
    const runtime = start({ db: await createDb(), secret: 'better-auth-test-secret', baseURL: 'http://localhost', rateLimit: { limit } })
    await runtime.visitor.createUser({ email: 'limit@example.com', password: 'Password1!' })
    const signIn = async (body: unknown) => {
      const response = await runtime.handler(new Request('http://localhost/api/auth/sign-in/email', {
        method: 'POST', headers: { origin: 'http://localhost', 'content-type': 'application/json' }, body: JSON.stringify(body),
      }))
      return [response.status, response.headers.has('set-cookie')]
    }
    expect(await signIn({ email: 'Limit@Example.com', password: 'Password1!' })).toEqual([200, true])
    expect(limit.mock.calls).toEqual([[{ key: 'auth:login:email:limit@example.com' }]])
    success = false
    expect(await signIn({ email: 'limit@example.com', password: 'Password1!' })).toEqual([429, false])
    expect(await signIn({ email: ['limit@example.com'], password: 'Password1!' })).toEqual([400, false])
    expect(limit).toHaveBeenCalledTimes(2)
  })

  it('has no session when it ends while Better Auth extends it', async () => {
    const { db, visitor } = await setup()
    await visitor.createUser({ email: 'ends@example.com', password: 'Password1!' })
    const { session } = await visitor.signIn({ email: 'ends@example.com', password: 'Password1!' })
    // Old enough to be extended, and the update finds no row, as when a sign-out was faster.
    await db.execute(sql`UPDATE session SET "expiresAt" = now() + interval '3 days'`)
    await db.execute(sql.raw('CREATE FUNCTION ended() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$'))
    await db.execute(sql.raw('CREATE TRIGGER ended BEFORE UPDATE ON session FOR EACH ROW EXECUTE FUNCTION ended()'))
    await expect(visitor.getSession(session)).resolves.toBeNull()
  })

  it('tells a database that fails from a visitor who is not signed in', async () => {
    const { db, visitor } = await setup()
    await visitor.createUser({ email: 'outage@example.com', password: 'Password1!' })
    const { session } = await visitor.signIn({ email: 'outage@example.com', password: 'Password1!' })
    const visit = (token: string) => visitor.getSession(token)
    const garbage = ['x', '%', '%E0%A4%A', 'a.b', 'a.b.c', 'é', '=', '"', ',', 'a; b=c', `${session}x`, session.replace(/.\./, '.'), 'x'.repeat(9000)]
    for (const token of garbage) await expect(visit(token), token.slice(0, 40)).resolves.toBeNull()
    await expect(visit(session)).resolves.toMatchObject({ sessionId: expect.any(String) })
    await db.execute(sql`ALTER TABLE session RENAME TO session_away`)
    await expect(visit(session)).rejects.toMatchObject({ code: 'AUTH_SESSION_CHECK_FAILED' })
    for (const token of garbage) await expect(visit(token), token.slice(0, 40)).resolves.toBeNull()
  })

  it.each([
    [{ secret: '' }, 'secret must be set'],
    [{ secret: undefined as unknown as string }, 'secret must be set'],
    [{ baseURL: undefined as unknown as string }, 'baseURL must be'],
    [{ baseURL: '/api/auth' }, 'baseURL must be'],
  ])('refuses to start with %j', async (override, message) => {
    const db = await createDb()
    expect(() => start({ db, secret: 'better-auth-test-secret', baseURL: 'http://localhost', ...override })).toThrow(message)
  })

  it('a password reset ends the sessions that were open before it', async () => {
    const db = await createDb()
    let token = ''
    const { visitor, handler } = start({
      db, secret: 'better-auth-test-secret', baseURL: 'http://localhost',
      sendResetPassword: async (input) => { token = input.token },
    })
    const post = (path: string, body: unknown) => handler(new Request(`http://localhost/api/auth${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost' }, body: JSON.stringify(body),
    }))
    await visitor.createUser({ email: 'reset@example.com', password: 'Attacker1!' })
    const before = await visitor.signIn({ email: 'reset@example.com', password: 'Attacker1!' })
    expect((await post('/request-password-reset', { email: 'reset@example.com' })).status).toBe(200)
    expect((await post('/reset-password', { token, newPassword: 'Recovered1!' })).status).toBe(200)
    await expect(visitor.getSession(before.session)).resolves.toBeNull()
    await expect(visitor.signIn({ email: 'reset@example.com', password: 'Recovered1!' })).resolves.toMatchObject({ principal: { userId: before.principal.userId } })
  })

  it('ends every session of one user, and hands the rest to endTokens, also on a reset and a new password', async () => {
    const db = await createDb()
    let token = ''
    const endTokens = vi.fn(async () => {})
    const { visitor, handler } = start({
      db, secret: 'better-auth-test-secret', baseURL: 'http://localhost', endTokens,
      sendResetPassword: async (input) => { token = input.token },
    })
    const post = async (path: string, body: unknown, session = '') => (await handler(new Request(`http://localhost/api/auth${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost', cookie: `platform.session_token=${session}` }, body: JSON.stringify(body),
    }))).status
    const signIn = (email: string, password = 'Password1!') => visitor.signIn({ email, password })
    for (const email of ['ann@example.com', 'bob@example.com']) await visitor.createUser({ email, password: 'Password1!' })
    const devices = [await signIn('ann@example.com'), await signIn('ann@example.com')]
    const bob = await signIn('bob@example.com')
    const { userId } = devices[0]!.principal

    await visitor.endSessions(userId, { keepTokens: true })
    for (const { session } of devices) expect(await visitor.getSession(session)).toBeNull()
    expect(endTokens).not.toHaveBeenCalled()
    await visitor.endSessions(userId)
    expect(endTokens.mock.calls).toEqual([[db, userId]])

    const again = await signIn('ann@example.com')
    expect(await post('/change-password', { currentPassword: 'Password1!', newPassword: 'Changed1!' }, again.session)).toBe(200)
    expect(endTokens).toHaveBeenCalledTimes(2)
    expect(await post('/request-password-reset', { email: 'ann@example.com' })).toBe(200)
    expect(await post('/reset-password', { token, newPassword: 'Recovered1!' })).toBe(200)
    expect(endTokens).toHaveBeenCalledTimes(3)
    expect(await visitor.getSession(bob.session)).toEqual(bob.principal)
  })
})

describe('the handler', () => {
  it('answers the routes of Better Auth, with GitHub and a link by email', async () => {
    const db = await createDb()
    const verificationEmails: Array<{ email: string; url: string; token: string }> = []
    const runtime = start({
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

    await runtime.visitor.createUser({ email: 'runtime@example.com', password: 'Password1!' })
    expect(verificationEmails).toHaveLength(1)
    expect(verificationEmails[0]).toMatchObject({ email: 'runtime@example.com' })
    expect(verificationEmails[0]!.url).toContain('/verify-email?token=')
    expect(verificationEmails[0]!.url).toContain('callbackURL=http%3A%2F%2Flocalhost%2Fclub%2F')
    const signedIn = await runtime.visitor.signIn({
      email: 'runtime@example.com',
      password: 'Password1!',
    })
    await expect(runtime.visitor.getSession(signedIn.session)).resolves.toMatchObject({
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

async function verifySyntheticJwt(token: string, runtime: ReturnType<typeof start>, userId: string, lifetime = 15 * 60) {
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
    const runtime = start({ ...options, db: await createDb(), jwtExpiresInSeconds: 3600 })
    await runtime.visitor.createUser(SYNTHETIC_LOGIN)
    const { session, principal } = await runtime.visitor.signIn(SYNTHETIC_LOGIN)
    const response = await runtime.handler(sessionRequest('get-session', session))
    const { session: stored } = await response.json() as { session: { expiresAt: string } }
    expect(new Date(stored.expiresAt).getTime() - Date.now()).toBeGreaterThan(6 * 24 * 60 * 60 * 1000)
    await verifySyntheticJwt(response.headers.get('set-auth-jwt')!, runtime, principal.userId, 3600)
    const { token } = await (await runtime.handler(sessionRequest('token', session))).json() as { token: string }
    await verifySyntheticJwt(token, runtime, principal.userId, 3600)
  })

  it('ends early when its key is deleted, and the session goes on', async () => {
    const db = await createDb()
    const runtime = start({ ...options, db })
    await runtime.visitor.createUser(SYNTHETIC_LOGIN)
    const { session, principal } = await runtime.visitor.signIn(SYNTHETIC_LOGIN)
    const jwt = async () => (await (await runtime.handler(sessionRequest('token', session))).json() as { token: string }).token
    const before = await jwt()
    // An expired key is still published, so only deleting it ends the JWTs that it signed.
    await db.execute(sql`UPDATE jwks SET "expiresAt" = now() - interval '1 day'`)
    await verifySyntheticJwt(before, runtime, principal.userId)
    await db.execute(sql`DELETE FROM jwks`)
    await verifySyntheticJwt(await jwt(), runtime, principal.userId)
    await expect(verifySyntheticJwt(before, runtime, principal.userId)).rejects.toThrow()
    await expect(runtime.visitor.getSession(session)).resolves.toEqual(principal)
  })

  it('comes from /token, where a 401 can be an outage, and /get-session tells which', async () => {
    const db = await createDb()
    const runtime = start({ ...options, db })
    await runtime.visitor.createUser(SYNTHETIC_LOGIN)
    const { session, principal } = await runtime.visitor.signIn(SYNTHETIC_LOGIN)
    const status = async (path: string) => (await runtime.handler(sessionRequest(path, session))).status
    await db.execute(sql`ALTER TABLE session RENAME TO session_away`)
    expect([await status('token'), await status('get-session')]).toEqual([401, 500])
    await db.execute(sql`ALTER TABLE session_away RENAME TO session`)
    await runtime.visitor.signOut(session)
    expect([await status('token'), await status('get-session')]).toEqual([401, 200])
    expect(await (await runtime.handler(sessionRequest('get-session', session))).json()).toBeNull()
  })

  it.each([0, -1, 1.5, NaN, Infinity, '30d' as never])('can not be %s', async (jwtExpiresInSeconds) => {
    const db = await createDb()
    expect(() => start({ ...options, db, jwtExpiresInSeconds })).toThrow('jwtExpiresInSeconds must be')
  })
})

describe('automatic session JWT header control — actual Better Auth HTTPS/PGlite', () => {
  it.each([undefined, false, true])('matching key with disableSettingJwtHeader=%s preserves authenticated cookie flows and explicit JWTs', async disableSettingJwtHeader => {
    const db = await createDb()
    const runtime = start({
      db, secret: SYNTHETIC_SECRET, baseURL: HTTPS_ORIGIN, cookiePrefix: 'club',
      ...(disableSettingJwtHeader === undefined ? {} : { disableSettingJwtHeader }),
    })
    await runtime.visitor.createUser(SYNTHETIC_LOGIN)
    const login = await runtime.visitor.signIn(SYNTHETIC_LOGIN)
    await expect(runtime.visitor.getSession(login.session)).resolves.toEqual(login.principal)
    const session = await runtime.handler(sessionRequest('get-session', login.session))
    expect(session.status).toBe(200)
    expect(await session.json()).toMatchObject({ user: { id: login.principal.userId } })
    const automaticJwt = session.headers.get('set-auth-jwt')
    if (disableSettingJwtHeader) expect(automaticJwt).toBeNull()
    else {
      expect(automaticJwt).toBeTruthy()
      await verifySyntheticJwt(automaticJwt!, runtime, login.principal.userId)
    }
    const explicit = await runtime.handler(sessionRequest('token', login.session))
    expect(explicit.status).toBe(200)
    const { token } = await explicit.json() as { token: string }
    await verifySyntheticJwt(token, runtime, login.principal.userId)
    await runtime.visitor.signOut(login.session)
    await expect(runtime.visitor.getSession(login.session)).resolves.toBeNull()
    expect((await runtime.handler(sessionRequest('token', login.session))).status).toBe(401)
  }, 30_000)

  it('retains old-secret encrypted JWKS: default fails after password/session creation, true restores cookies and explicit token fails closed', async () => {
    const db = await createDb()
    const config = { db, secret: SYNTHETIC_SECRET, baseURL: HTTPS_ORIGIN, cookiePrefix: 'club' }
    const original = start(config)
    await original.visitor.createUser(SYNTHETIC_LOGIN)
    const seed = await original.visitor.signIn(SYNTHETIC_LOGIN)
    await original.visitor.signOut(seed.session)
    const identityBefore = await db.select().from(betterAuthSchema.platformAccounts)
    const credentialsBefore = await db.select().from(betterAuthSchema.baAccount)
    const keysBefore = await db.select().from(betterAuthSchema.baJwks)
    expect(keysBefore).toHaveLength(1)
    expect(keysBefore[0]!.privateKey).not.toBe(keysBefore[0]!.publicKey)
    const publicJwksBefore = await (await original.handler(sessionRequest('jwks'))).json()
    const changed = start({ ...config, secret: SYNTHETIC_NEW_SECRET })
    const sessionsBefore = await db.select().from(betterAuthSchema.baSession)
    await expect(changed.visitor.signIn(SYNTHETIC_LOGIN)).rejects.toThrow(/Failed to decrypt private key/)
    expect(await db.select().from(betterAuthSchema.baSession)).toHaveLength(sessionsBefore.length + 1)

    const restored = start({
      ...config, secret: SYNTHETIC_NEW_SECRET, disableSettingJwtHeader: true,
    })
    const login = await restored.visitor.signIn(SYNTHETIC_LOGIN)
    await expect(restored.visitor.getSession(login.session)).resolves.toEqual(login.principal)
    const session = await restored.handler(sessionRequest('get-session', login.session))
    expect(session.status).toBe(200)
    expect(await session.json()).toMatchObject({ user: { id: login.principal.userId } })
    expect(session.headers.get('set-auth-jwt')).toBeNull()
    const explicit = await restored.handler(sessionRequest('token', login.session))
    expect(explicit.status).toBe(500)
    expect(await explicit.text()).not.toContain('"token"')
    expect(await (await restored.handler(sessionRequest('jwks'))).json()).toEqual(publicJwksBefore)
    await restored.visitor.signOut(login.session)
    await expect(restored.visitor.getSession(login.session)).resolves.toBeNull()
    expect(await db.select().from(betterAuthSchema.platformAccounts)).toEqual(identityBefore)
    expect(await db.select().from(betterAuthSchema.baAccount)).toEqual(credentialsBefore)
    expect(await db.select().from(betterAuthSchema.baJwks)).toEqual(keysBefore)
  }, 30_000)

  it('header suppression keeps wrong passwords, missing users and invalid/expired/revoked cookies denied', async () => {
    const db = await createDb()
    const runtime = start({
      db, secret: SYNTHETIC_SECRET, baseURL: HTTPS_ORIGIN, cookiePrefix: 'club',
      disableSettingJwtHeader: true,
    })
    await runtime.visitor.createUser(SYNTHETIC_LOGIN)
    const sessionsBeforeDeniedCredentials = await db.select().from(betterAuthSchema.baSession)
    await expect(runtime.visitor.signIn({ ...SYNTHETIC_LOGIN, password: 'WrongPassword1!' })).rejects.toMatchObject({ name: 'InvalidSessionError', reason: 'bad_credentials' })
    await expect(runtime.visitor.signIn({ ...SYNTHETIC_LOGIN, email: 'missing@example.com' })).rejects.toMatchObject({ name: 'InvalidSessionError', reason: 'bad_credentials' })
    expect(await db.select().from(betterAuthSchema.baSession)).toEqual(sessionsBeforeDeniedCredentials)
    const login = await runtime.visitor.signIn(SYNTHETIC_LOGIN)
    const tampered = `${login.session[0] === 'a' ? 'b' : 'a'}${login.session.slice(1)}`
    for (const cookie of [tampered, 'garbage', '']) {
      await expect(runtime.visitor.getSession(cookie)).resolves.toBeNull()
      expect((await runtime.handler(sessionRequest('token', cookie))).status).toBe(401)
    }
    await db.execute(sql`UPDATE session SET "expiresAt" = NOW() - INTERVAL '1 day' WHERE id = ${login.principal.sessionId}`)
    await expect(runtime.visitor.getSession(login.session)).resolves.toBeNull()
    expect((await runtime.handler(sessionRequest('token', login.session))).status).toBe(401)
    expect((await runtime.handler(sessionRequest('token'))).status).toBe(401)
    const fresh = await runtime.visitor.signIn(SYNTHETIC_LOGIN)
    await runtime.visitor.signOut(fresh.session)
    await expect(runtime.visitor.getSession(fresh.session)).resolves.toBeNull()
    expect((await runtime.handler(sessionRequest('token', fresh.session))).status).toBe(401)
  }, 30_000)
})
