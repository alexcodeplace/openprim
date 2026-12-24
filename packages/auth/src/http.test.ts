import { createPgliteClient } from '@openprim/db/pglite'
import { limitVisitors } from '@openprim/util/rate-limit'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCustomAuth, customAuthSchema, pushSchema } from './engine-custom/index.js'
import { handleAuth, type HandleAuthOptions } from './http.js'
import { dbLinks, linksSchema, pushSchema as pushLinks, type LinksDb } from './links.js'

const origin = 'https://app.example.com'
const url = `${origin}/api/auth`

/** What an app writes for its emails, as in the README. */
async function setup(more: Partial<HandleAuthOptions> = {}) {
  const db = createPgliteClient({ schema: { ...customAuthSchema, ...linksSchema } })
  await pushSchema(db)
  await pushLinks(db)
  const auth = createCustomAuth({ db, origin, roles: { user: ['content.read'], editor: ['content.publish'] }, jwtSecrets: ['fixture-only signing key'], pepper: 'fixture-only pepper' })
  const links = dbLinks(db as LinksDb)
  const mails: { email: string; secret: string }[] = []
  const working: Promise<void>[] = []
  const sendLink = async (email: string) => {
    const user = await auth.getUser({ email })
    if (user?.status !== 'active') return
    mails.push({ email, secret: await links.issue(db as LinksDb, { purpose: 'password', userId: user.userId, minutes: 60 }) })
  }
  const report = vi.fn()
  const options = {
    auth, origin, report,
    async signUp(email: string) {
      if (!(await auth.getUser({ email }))) await auth.createUser({ email, roles: ['user'] })
      await sendLink(email)
    },
    requestPasswordReset: sendLink,
    async resetPassword(token: string, password: string) {
      const userId = await links.use(db as LinksDb, { purpose: 'password', secret: token })
      if (userId) await auth.setPassword(userId, password)
      return userId !== null
    },
    background: (work: Promise<void>) => { working.push(work) },
    rateLimit: { limit: async () => ({ success: true }) },
    visitorLimit: limitVisitors({ limit: async () => ({ success: true }) }, () => '192.0.2.1'),
    ...more,
  } as HandleAuthOptions
  await auth.createUser({ email: 'ann@example.com', password: 'right password' })
  const { userId } = await auth.createUser({ email: 'disabled@example.com', password: 'right password' })
  await auth.disableUser(userId)
  const ask = (method: string, body?: unknown, headers: Record<string, string> = { origin }) =>
    handleAuth(new Request(url, { method, headers, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) }), options)
  return { auth, db, mails, report, options, ask, sent: () => Promise.all(working) }
}

/** Everything that a visitor can compare. */
const seen = async (response: Response) => ({ status: response.status, body: await response.text(), headers: [...response.headers] })
const cookiesOf = (response: Response) => response.headers.getSetCookie().map((cookie) => cookie.split(';')[0]).join('; ')

describe('handleAuth', () => {
  let app: Awaited<ReturnType<typeof setup>>
  beforeEach(async () => { app = await setup() })
  afterEach(async () => { await app.db.$client.close() })

  it('signs in, says who it is, and signs out', async () => {
    const signedIn = await app.ask('POST', { action: 'sign-in', email: 'Ann@Example.com', password: 'right password' })
    expect(signedIn.status).toBe(200)
    expect(signedIn.headers.get('cache-control')).toBe('private, no-store')
    const { user } = await signedIn.json() as { user: { userId: string } }
    expect(user).toMatchObject({ userId: expect.any(String), roles: ['user'], capabilities: ['content.read'] })
    const cookie = cookiesOf(signedIn)
    expect(await (await app.ask('GET', undefined, { cookie })).json()).toEqual({ user })
    const signedOut = await app.ask('DELETE', undefined, { cookie, origin })
    expect(signedOut.status).toBe(204)
    expect(signedOut.headers.getSetCookie().every((each) => each.includes('Max-Age=0'))).toBe(true)
    expect(await (await app.ask('GET', undefined, { cookie })).json()).toEqual({ user: null })
  })

  it.each([
    ['sign-in', { password: 'wrong password' }, 401],
    ['sign-up', {}, 202],
    ['request-password-reset', {}, 202],
  ])('answers %s the same for everybody', async (action, more, status) => {
    const answers = []
    for (const email of ['ann@example.com', 'disabled@example.com', 'nobody@example.com']) answers.push(await seen(await app.ask('POST', { action, email, ...more })))
    expect(answers[0]!.status).toBe(status)
    expect(answers[1]).toEqual(answers[0])
    expect(answers[2]).toEqual(answers[0])
    await app.sent()
  })

  it('does not wait for an email, and tells nobody that it failed', async () => {
    const never = await setup({ signUp: () => new Promise(() => undefined) } as Partial<HandleAuthOptions>)
    expect((await never.ask('POST', { action: 'sign-up', email: 'new@example.com' })).status).toBe(202)
    await never.db.$client.close()
    const wrong = new Error('the mail server is away')
    const failing = await setup({ requestPasswordReset: async () => { throw wrong } } as Partial<HandleAuthOptions>)
    expect((await failing.ask('POST', { action: 'request-password-reset', email: 'ann@example.com' })).status).toBe(202)
    await failing.sent()
    expect(failing.report).toHaveBeenCalledExactlyOnceWith(wrong)
    await failing.db.$client.close()
  })

  it('makes an account with a link, and only the one who has it chooses the password', async () => {
    await app.ask('POST', { action: 'sign-up', email: 'new@example.com' })
    await app.sent()
    // Nobody can sign in before that, with or without a password.
    expect((await app.ask('POST', { action: 'sign-in', email: 'new@example.com', password: 'anything at all' })).status).toBe(401)
    const { email, secret: token } = app.mails.at(-1)!
    expect(email).toBe('new@example.com')
    const short = await app.ask('POST', { action: 'reset-password', token, password: 'short' })
    expect([short.status, await short.json()]).toMatchObject([422, { error: { code: 'PASSWORD_TOO_SHORT', fields: [{ field: 'password' }] } }])
    expect((await app.ask('POST', { action: 'reset-password', token, password: 'a new password' })).status).toBe(204)
    expect((await app.ask('POST', { action: 'sign-in', email, password: 'a new password' })).status).toBe(200)
    const again = await app.ask('POST', { action: 'reset-password', token, password: 'another password' })
    expect([again.status, await again.json()]).toMatchObject([400, { error: { code: 'LINK_OVER' } }])
  })

  it('sends an email to people with an account who may come in, and leaves an invited one its role', async () => {
    const { userId } = await app.auth.createUser({ email: 'invited@example.com', roles: ['editor'] })
    for (const action of ['sign-up', 'request-password-reset']) {
      for (const email of ['ann@example.com', 'invited@example.com', 'disabled@example.com']) expect((await app.ask('POST', { action, email })).status).toBe(202)
    }
    expect((await app.ask('POST', { action: 'request-password-reset', email: 'nobody@example.com' })).status).toBe(202)
    await app.sent()
    expect(app.report).not.toHaveBeenCalled()
    expect(app.mails.map(({ email }) => email).sort()).toEqual(['ann@example.com', 'ann@example.com', 'invited@example.com', 'invited@example.com'])
    expect(await app.auth.getUser({ email: 'invited@example.com' })).toMatchObject({ userId, roles: ['editor'] })
    // Nobody lost the password that they had.
    expect((await app.ask('POST', { action: 'sign-in', email: 'ann@example.com', password: 'right password' })).status).toBe(200)
    expect(await app.auth.getUser({ email: 'nobody@example.com' })).toBeNull()
  })

  it('refuses every change from another website', async () => {
    const actions = [
      ['POST', { action: 'sign-in', email: 'ann@example.com', password: 'right password' }], ['DELETE', undefined],
      ['POST', { action: 'sign-up', email: 'new@example.com' }], ['POST', { action: 'request-password-reset', email: 'ann@example.com' }],
      ['POST', { action: 'reset-password', token: 'token', password: 'a new password' }],
    ] as const
    for (const headers of [{}, { origin: 'https://other.example' }, { 'sec-fetch-site': 'cross-site' }] as Record<string, string>[]) {
      for (const [method, body] of actions) {
        const response = await app.ask(method, body, headers)
        expect([response.status, await response.json()]).toMatchObject([403, { error: { code: 'WRONG_ORIGIN' } }])
      }
    }
    expect(app.mails).toEqual([])
  })

  it('asks the limit before anything else, for the visitor and for the address', async () => {
    const limit = vi.fn(async ({ key }: { key: string }) => ({ success: !key.endsWith('ann@example.com') }))
    const signUp = vi.fn()
    const limited = await setup({ signUp, rateLimit: { limit }, visitorLimit: limitVisitors({ limit }, () => '2001:db8:1:2::7') } as Partial<HandleAuthOptions>)
    const response = await limited.ask('POST', { action: 'sign-up', email: ' ANN@example.com' })
    expect([response.status, await response.json()]).toMatchObject([429, { error: { code: 'RATE_LIMITED' } }])
    expect(limit.mock.calls.map(([{ key }]) => key)).toEqual(['auth:email:visitor:2001:db8:1:2::/64', 'auth:email:ann@example.com'])
    expect(signUp).not.toHaveBeenCalled()
    await limited.db.$client.close()
  })

  it.each([
    ['no JSON', 'email=ann', 400, 'INVALID_REQUEST'],
    ['a list', '[]', 400, 'INVALID_REQUEST'],
    ['an unknown action', { action: 'constructor' }, 400, 'INVALID_REQUEST'],
    ['too much', { action: 'sign-in', email: 'a'.repeat(20_000), password: 'x' }, 400, 'INVALID_REQUEST'],
    ['an email that is no text', { action: 'sign-in', email: { toLowerCase: 1 }, password: 'x' }, 422, 'INVALID_EMAIL'],
    ['no password', { action: 'sign-in', email: 'ann@example.com' }, 422, 'INVALID_PASSWORD'],
    ['two addresses', { action: 'sign-up', email: 'a@example.com,b@example.com' }, 422, 'INVALID_EMAIL'],
  ])('refuses %s', async (_name, body, status, code) => {
    const response = await app.ask('POST', body)
    expect([response.status, await response.json()]).toMatchObject([status, { error: { code } }])
    expect(app.report).not.toHaveBeenCalled()
  })

  it('says what it does not do', async () => {
    const response = await app.ask('PUT', {})
    expect([response.status, response.headers.get('allow')]).toEqual([405, 'GET, POST, DELETE'])
    const { auth } = app
    for (const action of ['sign-up', 'request-password-reset', 'reset-password']) {
      const body = JSON.stringify({ action, email: 'ann@example.com', token: 'token', password: 'a new password' })
      const answer = await handleAuth(new Request(url, { method: 'POST', headers: { origin }, body }), { auth, origin, texts: { NOT_OFFERED: 'Geht hier nicht.' } })
      expect([answer.status, await answer.json()]).toMatchObject([404, { error: { code: 'NOT_OFFERED', message: 'Geht hier nicht.' } }])
    }
  })

  it('refuses settings that would lose an email or let anybody send many', async () => {
    const { auth } = app
    const signUp = async () => undefined
    await expect(handleAuth(new Request(url), { auth, origin, signUp } as never)).rejects.toThrow('need background, rateLimit and visitorLimit')
    await expect(handleAuth(new Request(url), { auth, origin: 'app.example.com' })).rejects.toThrow('origin has to be')
  })

  it('keeps an error of the database inside', async () => {
    const wrong = new Error('connect ECONNREFUSED 10.0.0.7:5432')
    const broken = await setup({ resetPassword: async () => { throw wrong } } as Partial<HandleAuthOptions>)
    const response = await broken.ask('POST', { action: 'reset-password', token: 'token', password: 'a new password' })
    expect(response.status).toBe(500)
    expect(await response.text()).not.toContain('10.0.0.7')
    expect(broken.report).toHaveBeenCalledWith(wrong)
    await broken.db.$client.close()
  })
})
