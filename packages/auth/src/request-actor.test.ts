import { describe, expect, it, vi } from 'vitest'
import { createAuth, keyActor, normalizeEmail, requestActor, type RequestActorOptions } from './index.js'

const ORIGIN = 'https://app.example.com'
const never = async (): Promise<never> => { throw new Error('not in this test') }
const auth = createAuth({
  verifySession: async (token) => (token === 'ann' ? { userId: 'ann', sessionId: 's', roles: ['user'] } : null),
  refresh: async () => null, signIn: never, signOut: never,
}, { origin: ORIGIN, roles: { user: ['notes.read'] } })
const keys = { verify: vi.fn(async (key: string) => (key === 'good.key' ? { id: '1', owner: 'acme', capabilities: ['orders.read'] } : null)) }
const program = { userId: 'key:1', tenantId: 'acme', capabilities: ['orders.read'] }

const ask = (headers: Record<string, string>, more: Partial<RequestActorOptions> = {}, method = 'POST') =>
  requestActor({ method, headers: new Headers(headers) }, new Headers(), { auth, keys, ...more })

describe('requestActor', () => {
  it('gives the program behind an API key, from anywhere', async () => {
    expect(await ask({ authorization: 'Bearer good.key' })).toEqual(program)
    expect(await ask({ authorization: 'bearer  good.key', cookie: 'access_token=ann', origin: 'https://evil.example' })).toEqual(program)
  })

  it('gives the person with a session, and what they may do here', async () => {
    const session = { cookie: 'access_token=ann', origin: ORIGIN }
    expect(await ask(session)).toMatchObject({ userId: 'ann', capabilities: ['notes.read'] })
    const inTeam = { userId: 'ann', tenantId: 'acme', capabilities: ['members.manage'] }
    const user = vi.fn(async () => inTeam)
    expect(await ask(session, { user })).toEqual(inTeam)
    expect(user).toHaveBeenCalledWith(expect.objectContaining({ userId: 'ann', sessionId: 's' }))
    expect(await ask(session, { user: () => null })).toBeNull()
    // A key of `auth.keys` belongs to a user, too.
    expect(await ask({ authorization: 'Bearer ann' }, { user })).toEqual(inTeam)
  })

  it('gives nobody for a wrong key, also beside a good session', async () => {
    const user = vi.fn(() => program)
    for (const wrong of [{}, { authorization: 'Bearer wrong' }, { authorization: 'Bearer wrong.key', cookie: 'access_token=ann', origin: ORIGIN }] as Record<string, string>[]) {
      expect(await ask(wrong, { user })).toBeNull()
    }
    expect(user).not.toHaveBeenCalled()
  })

  it('looks at no cookie beside a key, also with an engine that knows only cookies', async () => {
    const ann = { userId: 'ann', sessionId: 's', roles: ['user'], capabilities: ['notes.read'] }
    const onlyCookies = { getSession: async ({ headers }: { headers: Headers }) => (headers.get('cookie') === 'session=ann' ? ann : null) }
    expect(await ask({ cookie: 'session=ann' }, { auth: onlyCookies })).toEqual(ann)
    expect(await ask({ cookie: 'session=ann', authorization: 'Bearer wrong.key' }, { auth: onlyCookies })).toBeNull()
    expect(await ask({ cookie: 'session=ann', authorization: 'Bearer good.key' }, { auth: onlyCookies })).toEqual(program)
  })

  it('refuses a change that comes from another website with a cookie', async () => {
    for (const authorization of ['', 'Basic YW5uOnB3', 'Bearer']) {
      await expect(ask({ authorization, cookie: 'access_token=ann', origin: 'https://evil.example' })).rejects.toMatchObject({ name: 'WrongOriginError' })
    }
  })

  it('passes on that the keys could not be read', async () => {
    await expect(ask({ authorization: 'Bearer good.key' }, { keys: { verify: async () => { throw new Error('database down') } } })).rejects.toThrow('database down')
    expect(await keyActor(keys, 'wrong')).toBeNull()
  })
})

it('knows an email address when it sees one', () => {
  expect(normalizeEmail(' Ada@Example.com ')).toBe('ada@example.com')
  for (const wrong of ['', 'ada', 'ada@', '@example.com', 'a@b@c', 'Ada <ada@example.com>', 'ada@example.com, bob@example.com', `${'a'.repeat(250)}@b.de`]) {
    expect(normalizeEmail(wrong), wrong).toBeNull()
  }
})
