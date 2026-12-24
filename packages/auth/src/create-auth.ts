import { addCookies, ask, createGuard } from './guard.js'
import type { Roles } from './roles.js'
import type { AuthEngine, AuthRequest, Principal, SessionTokens, SignInCredentials } from './types.js'

export type SessionCookie = {
  /** Two apps on one host need different names, also when they have different ports. */
  name?: string
  /** Where the browser sends it. `/` unless you say otherwise. With several, it is set once for each. */
  path?: string | readonly string[]
}

export type AuthOptions<R extends Roles = Roles> = {
  /** The address of your site, such as `https://app.example.com`, or several. A change that comes from another website is refused. */
  origin: string | readonly string[]
  roles: R
  /**
   * `access_token` and `refresh_token` at `/` unless you say otherwise. With another path, a cookie needs another name too: a browser
   * keeps the one at the old path beside it, and the older of two refresh tokens signs people out.
   */
  cookies?: { access?: SessionCookie; refresh?: SessionCookie }
  /** Where the roles of a user are, when the engine does not know them. */
  getRoles?(userId: string): Promise<readonly string[]>
}

export type Auth<Role extends string = string> = {
  /** Signs somebody in and puts the cookies into `answer`, the headers of your response. */
  signIn(request: AuthRequest, credentials: SignInCredentials, answer: Headers): Promise<Principal>
  /**
   * Who sent the request. Throws when nobody is signed in or when they don't have this role or a higher one. It renews the session when
   * it has to, so `answer` has to reach the browser, also with an error: otherwise people are signed out, on all their devices.
   */
  require(request: AuthRequest, role: Role, answer: Headers): Promise<Principal>
  /** Who sent the request, or null when nobody is signed in. It renews the session, as `require` does. */
  getSession(request: AuthRequest, answer: Headers): Promise<Principal | null>
  /** Ends the session and takes the cookies back. */
  signOut(request: AuthRequest, answer: Headers): Promise<void>
}

/** The browser may keep a cookie for as long as a session can last. What ends a session is the engine. */
const COOKIE_SECONDS = 30 * 24 * 60 * 60
const COOKIE_NAME = /^[\w!#$%&'*+.^`|~-]+$/
const LOCAL = /^(?:localhost|.+\.localhost|127\.0\.0\.1|\[::1\])$/

function originsOf(given: string | readonly string[]): string[] {
  const origins = (typeof given === 'string' ? [given] : [...given]).map((each) => {
    const url = URL.canParse(each) ? new URL(each) : undefined
    if (url?.protocol === 'https:' || (url?.protocol === 'http:' && LOCAL.test(url.hostname))) return url.origin
    throw new TypeError('origin has to be the https address of your site, or http on localhost')
  })
  if (origins.length === 0) throw new TypeError('origin is missing')
  return origins
}

function cookieOf({ name, path }: SessionCookie = {}, fallback: string, secure: boolean) {
  const cookie = name ?? fallback
  const paths = path === undefined ? ['/'] : typeof path === 'string' ? [path] : [...path]
  if (!COOKIE_NAME.test(cookie)) throw new TypeError(`${JSON.stringify(cookie)} can not be the name of a cookie`)
  if (paths.length === 0 || paths.some((each) => !/^\/[^;,\s]*$/.test(each))) throw new TypeError('the path of a cookie has to start with /')
  if (/^__Host-/i.test(cookie) && (paths.join() !== '/' || !secure)) throw new TypeError('a __Host- cookie needs https and the path /')
  if (/^__Secure-/i.test(cookie) && !secure) throw new TypeError('a __Secure- cookie needs https')
  const attributes = `HttpOnly;${secure ? ' Secure;' : ''} SameSite=Lax`
  return {
    name: cookie,
    read(headers: Headers): string | undefined {
      for (const part of (headers.get('cookie') ?? '').split(';')) {
        const at = part.indexOf('=')
        if (at > 0 && part.slice(0, at).trim() === cookie) return part.slice(at + 1).trim() || undefined
      }
      return undefined
    },
    write(answer: Headers, value: string): void {
      addCookies(answer, paths.map((each) => `${cookie}=${value}; Max-Age=${value ? COOKIE_SECONDS : 0}; Path=${each}; ${attributes}`))
    },
  }
}

/** `createAuth`, and what an engine of ours needs beside it. */
export function createSessions<const R extends Roles>(engine: AuthEngine, options: AuthOptions<R>) {
  const origins = originsOf(options.origin)
  const { assertOrigin, assertSafe, principalOf, requireRole, roles } = createGuard(origins, options.roles, options.getRoles)
  const secure = origins.some((origin) => origin.startsWith('https:'))
  const accessCookie = cookieOf(options.cookies?.access, 'access_token', secure)
  const refreshCookie = cookieOf(options.cookies?.refresh, 'refresh_token', secure)
  if (accessCookie.name === refreshCookie.name) throw new TypeError('the two cookies need different names')

  function credentialsOf({ headers }: AuthRequest) {
    return {
      bearer: /^Bearer +(\S+)$/i.exec(headers.get('authorization')?.trim() ?? '')?.[1],
      accessToken: accessCookie.read(headers),
      refreshToken: refreshCookie.read(headers),
    }
  }

  function clear(answer: Headers): void {
    accessCookie.write(answer, '')
    refreshCookie.write(answer, '')
  }

  /** Without a new refresh token, the browser keeps the one it has. */
  function save(answer: Headers, { accessToken, refreshToken }: SessionTokens): void {
    accessCookie.write(answer, accessToken)
    if (refreshToken) refreshCookie.write(answer, refreshToken)
  }

  async function start(tokens: SessionTokens, answer: Headers): Promise<Principal> {
    const user = await principalOf(tokens.principal)
    save(answer, tokens)
    return user
  }

  async function getSession(request: AuthRequest, answer: Headers): Promise<Principal | null> {
    const { bearer, accessToken, refreshToken } = credentialsOf(request)
    // A key that somebody sends by hand counts alone. A browser never adds one by itself, so the address does not matter.
    if (bearer) return ask(async () => {
      const user = await engine.verifySession(bearer)
      return user && principalOf(user)
    })
    if (!accessToken && !refreshToken) return null
    assertSafe(request)

    const known = accessToken ? await ask(async () => {
      const user = await engine.verifySession(accessToken)
      return user && principalOf(user)
    }) : null
    if (known || !refreshToken) return known
    const renewed = await ask(() => engine.refresh(refreshToken))
    if (!renewed) {
      clear(answer)
      return null
    }
    // The cookies first: the old refresh token is used up, whatever goes wrong from here on.
    save(answer, renewed)
    return ask(() => principalOf(renewed.principal))
  }

  const auth: Auth<keyof R & string> = {
    async signIn(request, credentials, answer) {
      assertOrigin(request)
      return start(await engine.signIn(credentials, request), answer)
    },

    getSession,
    require: requireRole(getSession),

    async signOut(request, answer) {
      const { bearer, accessToken, refreshToken } = credentialsOf(request)
      if (bearer) {
        await ask(() => engine.signOut({ accessToken: bearer }).then(() => null))
        return
      }
      assertOrigin(request)
      try {
        if (accessToken || refreshToken) await ask(() => engine.signOut({ accessToken, refreshToken }).then(() => null))
      } finally {
        // Whoever signs out is out in this browser, also when the database is away.
        clear(answer)
      }
    },
  }
  return { auth, start, roles }
}

/** Signing in, staying signed in and signing out, with cookies, on top of an engine of your own. */
export function createAuth<const R extends Roles>(engine: AuthEngine, options: AuthOptions<R>): Auth<keyof R & string> {
  return createSessions(engine, options).auth
}
