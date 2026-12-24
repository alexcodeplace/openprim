import { createAuth, InvalidSessionError, type AuthEngine } from '@openprim/auth'
import { handleAuth, type HandleAuthOptions } from '@openprim/auth/http'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AuthProvider, httpAuth, isAuthClientError, useCurrentUser, usePasswordReset, useSignIn, useSignOut, useSignUp } from './index.js'

const SITE = 'https://app.example.com'
const ann = { userId: 'ann', sessionId: 's1', roles: ['editor'] }

/** The real server side with users in memory, and a browser that keeps its cookies. */
function serve() {
  const passwords = new Map([['ann@example.com', 'right password']])
  const jar = new Map<string, string>()
  const mails: string[] = []
  const working: Promise<void>[] = []
  let ended = false
  const engine: AuthEngine = {
    async signIn({ email, password }) {
      if (passwords.get(email) !== password) throw new InvalidSessionError('invalid credentials', 'bad_credentials')
      ended = false
      return { principal: ann, accessToken: 'access-1', refreshToken: 'refresh-1' }
    },
    verifySession: async (token) => !ended && /^access-[12]$/.test(token) ? ann : null,
    refresh: async (token) => !ended && token === 'refresh-1' ? { principal: ann, accessToken: 'access-2' } : null,
    async signOut() { ended = true },
  }
  const auth = createAuth(engine, { origin: SITE, roles: { viewer: ['content.read'], editor: ['content.publish'] } })
  const options: HandleAuthOptions = {
    auth, origin: SITE, report: () => undefined,
    signUp: async (email) => { mails.push(`sign-up ${email}`) },
    requestPasswordReset: async (email) => { if (passwords.has(email)) mails.push(`reset ${email}`) },
    async resetPassword(token, password) {
      if (token !== 'good') return false
      passwords.set('ann@example.com', password)
      return true
    },
    background: (work) => { working.push(work) },
    rateLimit: { limit: async ({ key }) => ({ success: !key.includes('too-often') }) },
    visitorLimit: { check: async () => undefined },
  }
  // A browser adds the address of the page to a relative one, its origin to a change, and its cookies.
  const fetch = vi.fn(async (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    if (init.method !== 'GET') headers.set('origin', SITE)
    if (jar.size > 0) headers.set('cookie', [...jar].map(([name, value]) => `${name}=${value}`).join('; '))
    const response = await handleAuth(new Request(new URL(url, SITE).href, { ...init, headers }), options)
    for (const cookie of response.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie)!
      if (value) jar.set(name!, value)
      else jar.delete(name!)
    }
    return response
  })
  vi.stubGlobal('fetch', fetch)
  return { fetch, jar, mails, sent: () => Promise.all(working) }
}

afterEach(() => vi.unstubAllGlobals())

describe('httpAuth and handleAuth', () => {
  const client = httpAuth('/api/auth')
  let server: ReturnType<typeof serve>
  beforeEach(() => { server = serve() })
  const editor = { userId: 'ann', sessionId: 's1', roles: ['viewer', 'editor'], capabilities: ['content.read', 'content.publish'] }

  it('sign in, stay signed in and sign out', async () => {
    expect(await client.getCurrentUser()).toBeNull()
    expect(await client.signIn({ email: 'ann@example.com', password: 'right password' })).toEqual(editor)
    expect(await client.getCurrentUser()).toEqual(editor)
    server.jar.set('access_token', 'too old')
    expect(await client.getCurrentUser()).toEqual(editor)
    expect(server.jar.get('access_token')).toBe('access-2')
    await client.signOut()
    expect(server.jar.size).toBe(0)
    expect(await client.getCurrentUser()).toBeNull()
  })

  it('tell the visitor what the server said, and which input was wrong', async () => {
    const wrong: unknown = await client.signIn({ email: 'ann@example.com', password: 'wrong' }).catch((error: unknown) => error)
    expect(isAuthClientError(wrong)).toBe(true)
    expect(wrong).toMatchObject({ code: 'INVALID_CREDENTIALS', message: 'The email or the password is wrong.', fields: [] })
    await expect(client.resetPassword('good', 'short')).rejects.toMatchObject({
      code: 'PASSWORD_TOO_SHORT', fields: [{ field: 'password', message: 'Please choose a password with at least 8 characters.' }],
    })
  })

  it('send links by email, and set the password behind one', async () => {
    expect(await client.signUp({ email: ' New@Example.com ' })).toBeNull()
    await client.requestPasswordReset('ann@example.com')
    await client.requestPasswordReset('nobody@example.com')
    await server.sent()
    expect(server.mails).toEqual(['sign-up new@example.com', 'reset ann@example.com'])
    await expect(client.requestPasswordReset('too-often@example.com')).rejects.toMatchObject({ code: 'RATE_LIMITED' })
    await expect(client.resetPassword('used', 'a new password')).rejects.toMatchObject({ code: 'LINK_OVER' })
    await client.resetPassword('good', 'a new password')
    expect(await client.signIn({ email: 'ann@example.com', password: 'a new password' })).toEqual(editor)
  })

  it('does not lose a password that somebody typed for a new account', async () => {
    await expect(client.signUp({ email: 'new@example.com', password: 'typed' })).rejects.toThrow('behind the link')
    expect(server.fetch).not.toHaveBeenCalled()
  })

  it('fill the hooks', async () => {
    const wrapper = ({ children }: { children: ReactNode }) => <AuthProvider client={client}>{children}</AuthProvider>
    const { result } = renderHook(() => ({
      current: useCurrentUser(), signIn: useSignIn(), signOut: useSignOut(), signUp: useSignUp(), password: usePasswordReset(),
    }), { wrapper })
    await waitFor(() => expect(result.current.current.loading).toBe(false))
    expect(result.current.signIn.error).toBeNull()
    // Nobody waits for this one. The screen uses `error`, so it ends there, and not as an unhandled rejection.
    act(() => { void result.current.signIn.signIn({ email: 'ann@example.com', password: 'wrong' }) })
    await waitFor(() => expect(result.current.signIn.error?.message).toBe('The email or the password is wrong.'))
    await act(async () => { await result.current.signIn.signIn({ email: 'ann@example.com', password: 'right password' }) })
    expect(result.current.current.user).toEqual(editor)
    expect(result.current.signIn.error).toBeNull()
    await act(async () => { await result.current.signOut.signOut() })
    expect(result.current.current.user).toBeNull()
    await act(async () => { await result.current.signUp.signUp({ email: 'new@example.com' }) })
    expect(result.current.current.user).toBeNull()
  })

  it('cope with no answer, and with one that is not ours', async () => {
    vi.stubGlobal('fetch', async () => { throw new TypeError('Failed to fetch') })
    await expect(client.getCurrentUser()).rejects.toMatchObject({ code: 'NO_ANSWER', message: expect.stringContaining('connection') })
    await expect(httpAuth('/api/auth', { noAnswer: 'Keine Antwort.' }).signOut()).rejects.toThrow('Keine Antwort.')
    vi.stubGlobal('fetch', async () => new Response('<h1>Bad gateway</h1>', { status: 502 }))
    await expect(client.getCurrentUser()).rejects.toMatchObject({ code: 'AUTH_CLIENT_ERROR', message: expect.stringContaining('502') })
  })

  it('take a page that is not ours for a failure, also when it answers with 200', async () => {
    const calls: (() => Promise<unknown>)[] = [
      () => client.getCurrentUser(), () => client.signIn({ email: 'ann@example.com', password: 'right password' }), () => client.signOut(),
      () => client.signUp({ email: 'new@example.com' }), () => client.requestPasswordReset('ann@example.com'), () => client.resetPassword('good', 'a new password'),
    ]
    vi.stubGlobal('fetch', async () => new Response('<h1>Welcome</h1>'))
    for (const call of calls) expect(isAuthClientError(await call().catch((error: unknown) => error))).toBe(true)
    for (const body of ['null', '{}', '[]', '"user"']) {
      vi.stubGlobal('fetch', async () => new Response(body))
      expect(isAuthClientError(await client.getCurrentUser().catch((error: unknown) => error)), body).toBe(true)
    }
  })
})
