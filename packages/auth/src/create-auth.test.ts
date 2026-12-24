import { describe, expect, it, vi } from 'vitest'
import { createAuth, InvalidSessionError, RateLimitedError, type AuthEngine, type AuthOptions, type SessionTokens, type SessionUser } from './index.js'

const roles = { user: [], editor: ['content.read', 'content.publish'], admin: ['users.manage', 'content.read'] }
const origin = 'https://app.example.com'
const ann: SessionUser = { userId: 'ann', sessionId: 's1', roles: ['editor'] }
const editor = { userId: 'ann', sessionId: 's1', roles: ['user', 'editor'], capabilities: ['content.read', 'content.publish'] }
const renewed: SessionTokens = { principal: ann, accessToken: 'access-2', refreshToken: 'refresh-2' }

function setup(engine: Partial<AuthEngine> = {}, options: Partial<AuthOptions<typeof roles>> = {}) {
  const calls = {
    signIn: vi.fn<AuthEngine['signIn']>(async () => ({ principal: ann, accessToken: 'access-1', refreshToken: 'refresh-1' })),
    verifySession: vi.fn<AuthEngine['verifySession']>(async (token) => ['access-1', 'access-2', 'key'].includes(token) ? ann : null),
    refresh: vi.fn<AuthEngine['refresh']>(async (token) => token === 'refresh-1' ? renewed : null),
    signOut: vi.fn<AuthEngine['signOut']>(async () => {}),
    ...engine,
  }
  return { calls, auth: createAuth(calls, { origin, roles, ...options }) }
}

const request = (method: string, headers: Record<string, string> = {}) => ({ method, headers: new Headers(headers) })
const from = (method: string, cookie: string, site: string | null = origin) =>
  request(method, { cookie, ...(site === null ? {} : { origin: site }) })
const both = 'theme=dark; access_token=old; refresh_token=refresh-1'
/** The cookies that the answer sets: name, value and path. */
const set = (answer: Headers) => answer.getSetCookie().map((cookie) => cookie.replace(/;.*(Path=[^;]*).*/, ' $1'))
const cleared = ['access_token= Path=/', 'refresh_token= Path=/']

describe('signing in', () => {
  it('checks the password and sets both cookies', async () => {
    const { auth, calls } = setup()
    const answer = new Headers()
    const [sent, credentials] = [from('POST', ''), { email: 'ann@example.com', password: 'pw' }]
    expect(await auth.signIn(sent, credentials, answer)).toEqual(editor)
    expect(calls.signIn).toHaveBeenCalledWith(credentials, sent)
    expect(answer.getSetCookie()).toEqual([
      'access_token=access-1; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Lax',
      'refresh_token=refresh-1; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Lax',
    ])
    expect(answer.get('cache-control')).toBe('private, no-store')
  })

  it('sets no cookie when the password is wrong', async () => {
    const wrong = new InvalidSessionError('invalid credentials', 'bad_credentials')
    const { auth } = setup({ signIn: async () => { throw wrong } })
    const answer = new Headers()
    await expect(auth.signIn(from('POST', ''), { email: 'ann@example.com', password: 'x' }, answer)).rejects.toBe(wrong)
    expect([...answer]).toEqual([])
  })

  it('is refused from another website, before the password is looked at', async () => {
    const { auth, calls } = setup()
    for (const method of ['GET', 'POST']) {
      await expect(auth.signIn(from(method, '', 'https://other.example'), { email: 'ann@example.com', password: 'pw' }, new Headers()))
        .rejects.toMatchObject({ name: 'WrongOriginError', publicError: { code: 'WRONG_ORIGIN', status: 403 } })
    }
    expect(calls.signIn).not.toHaveBeenCalled()
  })
})

describe('staying signed in', () => {
  it('knows the visitor by the access cookie and sets nothing', async () => {
    const { auth, calls } = setup()
    const answer = new Headers()
    expect(await auth.getSession(from('GET', 'access_token=access-1; refresh_token=refresh-1', null), answer)).toEqual(editor)
    expect([...answer]).toEqual([])
    expect(calls.refresh).not.toHaveBeenCalled()
  })

  it('renews a session that has run out, in the same request', async () => {
    const { auth } = setup()
    const answer = new Headers({ 'cache-control': 'private, max-age=0' })
    expect(await auth.require(from('GET', both, null), 'user', answer)).toEqual(editor)
    expect(set(answer)).toEqual(['access_token=access-2 Path=/', 'refresh_token=refresh-2 Path=/'])
    expect(answer.get('cache-control')).toBe('private, max-age=0')
  })

  it('never puts its cookies into an answer that a cache may keep for others', async () => {
    const { auth } = setup()
    const open = { 'cache-control': 'public, max-age=60', 'cdn-cache-control': 'max-age=60', 'cloudflare-cdn-cache-control': 'max-age=60', 'surrogate-control': 'max-age=60' }
    const quiet = new Headers(open)
    await auth.getSession(from('GET', 'access_token=access-1'), quiet)
    expect(Object.fromEntries(quiet)).toEqual(open)
    const answer = new Headers(open)
    await auth.getSession(from('GET', both), answer)
    expect(answer.get('cache-control')).toBe('private, no-store')
    expect([...answer.keys()].filter((name) => name !== 'set-cookie')).toEqual(['cache-control'])
  })

  it('leaves the refresh cookie alone when the engine gives no new one', async () => {
    const { auth } = setup({ refresh: async () => ({ principal: ann, accessToken: 'access-2' }) })
    const answer = new Headers()
    await auth.getSession(from('GET', both), answer)
    expect(set(answer)).toEqual(['access_token=access-2 Path=/'])
  })

  it('takes the cookies back when the session has ended, and not when only the access token is there', async () => {
    const { auth } = setup()
    const answer = new Headers()
    expect(await auth.getSession(from('GET', 'access_token=old; refresh_token=ended'), answer)).toBeNull()
    expect(set(answer)).toEqual(cleared)
    const other = new Headers()
    expect(await auth.getSession(from('GET', 'access_token=old'), other)).toBeNull()
    expect(await auth.getSession(request('GET'), other)).toBeNull()
    expect([...other]).toEqual([])
  })

  it('sets the new cookies also when the visitor is refused or their roles can not be read', async () => {
    const answer = new Headers()
    await expect(setup().auth.require(from('GET', both), 'admin', answer)).rejects.toMatchObject({ name: 'RoleDeniedError', role: 'admin' })
    expect(set(answer)).toHaveLength(2)
    const later = new Headers()
    const { auth } = setup({}, { getRoles: async () => { throw new Error('away') } })
    await expect(auth.getSession(from('GET', both), later)).rejects.toMatchObject({ code: 'AUTH_SESSION_CHECK_FAILED' })
    expect(set(later)).toHaveLength(2)
  })

  it('keeps the cookies when the session could not be checked, and says nothing about why', async () => {
    const reason = new Error('connect ECONNREFUSED 10.0.0.7:5432')
    for (const engine of [{ verifySession: async () => { throw reason } }, { refresh: async () => { throw reason } }]) {
      const answer = new Headers()
      const error: unknown = await setup(engine).auth.getSession(from('GET', both), answer).catch((thrown: unknown) => thrown)
      expect(error).toMatchObject({ code: 'AUTH_SESSION_CHECK_FAILED', cause: reason, publicError: { status: 503 } })
      expect(`${String(error)} ${JSON.stringify(error)}`).not.toContain('10.0.0.7')
      expect([...answer]).toEqual([])
    }
    const { auth } = setup({ refresh: async () => { throw new RateLimitedError() } })
    await expect(auth.getSession(from('GET', both), new Headers())).rejects.toBeInstanceOf(RateLimitedError)
  })

  it('takes an engine that throws for a visitor who is not signed in', async () => {
    const signedOut = async () => { throw new InvalidSessionError('ended') }
    const { auth } = setup({ verifySession: signedOut, refresh: signedOut })
    expect(await auth.getSession(from('GET', both), new Headers())).toBeNull()
  })
})

describe('a request from another website', () => {
  it.each([
    ['with another origin', from('POST', both, 'https://other.example')],
    ['with an origin that only starts the same', from('DELETE', both, `${origin}.other.example`)],
    ['with no word about where it comes from', from('PUT', both, null)],
    ['with the origin null, as from a frame', from('POST', both, 'null')],
    ['from another port', from('POST', both, `${origin}:8443`)],
    ['from a subdomain that is not on the list', request('POST', { cookie: both, 'sec-fetch-site': 'same-site' })],
    ['that opens a WebSocket', request('GET', { cookie: both, upgrade: 'websocket', origin: 'https://other.example' })],
  ])('can not change anything %s', async (_name, sent) => {
    const { auth, calls } = setup()
    const answer = new Headers()
    await expect(auth.require(sent, 'user', answer)).rejects.toMatchObject({ publicError: { code: 'WRONG_ORIGIN', status: 403 } })
    await expect(auth.getSession(sent, answer)).rejects.toMatchObject({ name: 'WrongOriginError' })
    expect([...answer]).toEqual([])
    expect(calls.verifySession).not.toHaveBeenCalled()
    expect(calls.refresh).not.toHaveBeenCalled()
  })

  it('may read, and may change things from one of your own websites', async () => {
    const { auth } = setup({}, { origin: [origin, 'https://admin.example.com/'] })
    expect(await auth.getSession(from('GET', both, 'https://other.example'), new Headers())).toEqual(editor)
    expect(await auth.getSession(from('POST', both), new Headers())).toEqual(editor)
    expect(await auth.getSession(from('POST', both, 'https://admin.example.com'), new Headers())).toEqual(editor)
    expect(await auth.getSession(request('POST', { cookie: both, 'sec-fetch-site': 'same-origin' }), new Headers())).toEqual(editor)
  })
})

describe('a key in the authorization header', () => {
  it('counts alone, from anywhere', async () => {
    const { auth, calls } = setup()
    expect(await auth.require(request('POST', { authorization: 'Bearer key' }), 'editor', new Headers())).toEqual(editor)
    const answer = new Headers()
    expect(await auth.getSession(request('POST', { authorization: 'bearer wrong', cookie: both }), answer)).toBeNull()
    expect([...answer]).toEqual([])
    expect(calls.refresh).not.toHaveBeenCalled()
  })

  it('leaves other schemes to those who ask for them', async () => {
    const { auth } = setup()
    expect(await auth.getSession(request('GET', { authorization: 'Basic YTpi', cookie: both }), new Headers())).toEqual(editor)
  })
})

describe('roles', () => {
  const as = (...held: string[]) => setup({ verifySession: async () => ({ ...ann, roles: held }) }).auth
  const read = from('GET', 'access_token=x')

  it('adds up what each role has, from the lowest to the highest', async () => {
    expect(await as('admin').require(read, 'user', new Headers())).toMatchObject({
      roles: ['user', 'editor', 'admin'], capabilities: ['content.read', 'content.publish', 'users.manage'],
    })
    expect(await as('editor', 'user').require(read, 'editor', new Headers())).toMatchObject({ roles: ['user', 'editor'] })
  })

  it('gives nothing for a role that is not on the list', async () => {
    expect(await as('Admin', 'constructor').getSession(read, new Headers())).toMatchObject({ roles: [], capabilities: [] })
    await expect(as('Admin').require(read, 'user', new Headers())).rejects.toMatchObject({ publicError: { code: 'ROLE_DENIED', status: 403 } })
  })

  it('tells a visitor who is not signed in from one who may not', async () => {
    await expect(as().require(request('GET'), 'user', new Headers())).rejects.toMatchObject({ publicError: { code: 'INVALID_SESSION', status: 401 } })
  })

  it('refuses a list or a question that can not be right', async () => {
    await expect(as('admin').require(read, 'boss' as 'admin', new Headers())).rejects.toThrow('"boss" is not one of your roles')
    for (const wrong of [{}, { 1: [] }, { ' ': [] }]) expect(() => setup({}, { roles: wrong as typeof roles })).toThrow(TypeError)
  })

  it('asks you for the roles when the engine does not know them, and keeps the customer they act for', async () => {
    const getRoles = vi.fn(async () => ['admin'])
    const { auth } = setup({ verifySession: async () => ({ ...ann, tenantId: 'acme' }) }, { getRoles })
    expect(await auth.require(read, 'admin', new Headers())).toMatchObject({ userId: 'ann', tenantId: 'acme', roles: ['user', 'editor', 'admin'] })
    expect(getRoles).toHaveBeenCalledWith('ann')
  })
})

describe('signing out', () => {
  it('ends the session and takes the cookies back', async () => {
    const { auth, calls } = setup()
    const answer = new Headers()
    await auth.signOut(from('POST', both), answer)
    expect(calls.signOut).toHaveBeenCalledWith({ accessToken: 'old', refreshToken: 'refresh-1' })
    expect(set(answer)).toEqual(cleared)
    const nobody = new Headers()
    await auth.signOut(from('POST', ''), nobody)
    expect(set(nobody)).toEqual(cleared)
    expect(calls.signOut).toHaveBeenCalledTimes(1)
  })

  it('takes the cookies back also when the database is away', async () => {
    const { auth } = setup({ signOut: async () => { throw new Error('away') } })
    const answer = new Headers()
    await expect(auth.signOut(from('POST', both), answer)).rejects.toMatchObject({ code: 'AUTH_SESSION_CHECK_FAILED' })
    expect(set(answer)).toEqual(cleared)
  })

  it('is refused from another website, also as a link', async () => {
    const { auth, calls } = setup()
    const answer = new Headers()
    for (const method of ['GET', 'POST']) {
      await expect(auth.signOut(from(method, both, 'https://other.example'), answer)).rejects.toMatchObject({ name: 'WrongOriginError' })
    }
    expect([...answer]).toEqual([])
    expect(calls.signOut).not.toHaveBeenCalled()
  })
})

describe('cookies', () => {
  it('have the names and paths that you choose', async () => {
    const { auth } = setup({}, { cookies: { access: { name: 'app_at', path: ['/api', '/admin'] }, refresh: { name: 'app_rt', path: '/api/renew' } } })
    const answer = new Headers()
    await auth.signIn(from('POST', ''), { email: 'ann@example.com', password: 'pw' }, answer)
    expect(set(answer)).toEqual(['app_at=access-1 Path=/api', 'app_at=access-1 Path=/admin', 'app_rt=refresh-1 Path=/api/renew'])
    expect(await auth.getSession(from('GET', 'access_token=access-1; app_at=access-1'), new Headers())).toEqual(editor)
    expect(await auth.getSession(from('GET', 'access_token=access-1'), new Headers())).toBeNull()
  })

  it('need https, except on your own computer', async () => {
    for (const local of ['http://localhost:3000', 'http://127.0.0.1:8787', 'http://app.localhost']) {
      const { auth } = setup({}, { origin: local })
      const answer = new Headers()
      await auth.signIn(from('POST', '', local), { email: 'ann@example.com', password: 'pw' }, answer)
      expect(answer.getSetCookie()[0]).toBe('access_token=access-1; Max-Age=2592000; Path=/; HttpOnly; SameSite=Lax')
    }
    for (const wrong of ['http://app.example.com', 'app.example.com', '*', '', []]) expect(() => setup({}, { origin: wrong })).toThrow('origin')
  })

  it('are refused when a browser would not take them', () => {
    for (const access of [{ name: 'a b' }, { name: '' }, { path: 'api' }, { path: '/a; Domain=example.com' }, { path: [] }, { name: '__Host-a', path: '/api' }]) {
      expect(() => setup({}, { cookies: { access } })).toThrow(TypeError)
    }
    expect(() => setup({}, { origin: 'http://localhost', cookies: { access: { name: '__Host-a' } } })).toThrow('__Host-')
    expect(() => setup({}, { origin: 'http://localhost', cookies: { access: { name: '__Secure-a' } } })).toThrow('__Secure-')
    expect(() => setup({}, { cookies: { access: { name: 'one' }, refresh: { name: 'one' } } })).toThrow('different names')
    expect(() => setup({}, { cookies: { access: { name: '__Secure-a', path: '/api' } } })).not.toThrow()
    expect(() => setup({}, { cookies: { access: { name: '__Host-a' } } })).not.toThrow()
  })
})
