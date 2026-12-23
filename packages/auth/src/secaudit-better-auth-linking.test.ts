import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPgliteClient } from '@openprim/db/pglite'
import {
  baAccount, baSession, betterAuthSchema, createBetterAuthRuntime, platformAccounts, pushSchema,
  type BetterAuthRuntime,
} from './engine-better-auth.js'

const origin = 'https://identity.example'
const baseURL = origin + '/api/auth'
const completeURL = origin + '/complete'
type ProviderIdentity = { id: number; email: string }
afterEach(() => vi.restoreAllMocks())

/** Only GitHub transport is synthetic. The callback, state and persisted identity are real. */
function githubTransport(identity: ProviderIdentity) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url === 'https://github.com/login/oauth/access_token') {
      expect(init?.method).toBe('POST')
      return Response.json({ access_token: 'isolated-github-access', token_type: 'bearer', scope: 'read:user,user:email' })
    }
    if (url === 'https://api.github.com/user') return Response.json({
      id: identity.id, email: identity.email, login: 'provider-user', name: 'Provider user',
      avatar_url: origin + '/avatar.png',
    })
    if (url === 'https://api.github.com/user/emails') return Response.json([
      { email: identity.email, primary: true, verified: true, visibility: 'private' },
    ])
    throw new Error('Unexpected external identity transport')
  })
}

async function setup(disableImplicitLinking?: boolean) {
  const db = createPgliteClient({ schema: betterAuthSchema })
  await pushSchema(db)
  const runtime = createBetterAuthRuntime({
    db, baseURL, secret: 'isolated-github-linking-secret-1234567890',
    disableSettingJwtHeader: true,
    ...(disableImplicitLinking === undefined ? {} : { disableImplicitLinking }),
    github: { clientId: 'isolated-github-client', clientSecret: 'isolated-github-secret' },
  })
  async function localUser(email: string) {
    const created = await runtime.engine.createUser({ email, password: 'Password-123!' })
    await db.update(platformAccounts).set({ emailVerified: true }).where(eq(platformAccounts.id, created.userId))
    return created.userId
  }
  return { db, runtime, localUser }
}

function cookieHeader(response: Response, session?: string) {
  return [
    ...(session ? ['__Secure-platform.session_token=' + session] : []),
    ...response.headers.getSetCookie().map(value => value.split(';', 1)[0]),
  ].join('; ')
}

async function callback(runtime: BetterAuthRuntime, session?: string) {
  const begin = await runtime.handler(new Request(baseURL + (session ? '/link-social' : '/sign-in/social'), {
    method: 'POST', headers: {
      origin, 'content-type': 'application/json',
      ...(session ? { cookie: '__Secure-platform.session_token=' + session } : {}),
    },
    body: JSON.stringify({ provider: 'github', callbackURL: completeURL, errorCallbackURL: origin + '/login', disableRedirect: true }),
  }))
  expect(begin.status).toBe(200)
  const body = await begin.json() as { url: string }
  const authorization = new URL(body.url)
  expect(authorization.origin).toBe('https://github.com')
  const state = authorization.searchParams.get('state')
  expect(state).toBeTruthy()
  const response = await runtime.handler(new Request(baseURL + '/callback/github?'
    + new URLSearchParams({ state: state!, code: 'isolated-provider-code' }), {
    headers: { cookie: cookieHeader(begin, session) },
  }))
  expect(response.status).toBe(302)
  return response
}

async function callbackSubject(runtime: BetterAuthRuntime, response: Response) {
  const current = await runtime.handler(new Request(baseURL + '/get-session', {
    headers: { cookie: cookieHeader(response) },
  }))
  expect(current.status).toBe(200)
  return await current.json() as { user: { id: string; email: string } } | null
}

describe('maintained GitHub explicit provider linking policy', () => {
  for (const flag of [undefined, false]) {
    it(`preserves the verified same-email default when the option is ${String(flag)}`, async () => {
      const fixture = await setup(flag)
      const email = 'existing-default@example.test'
      const userId = await fixture.localUser(email)
      githubTransport({ id: 730001, email })
      const response = await callback(fixture.runtime)
      expect(response.headers.get('location')).toBe(completeURL)
      expect(await callbackSubject(fixture.runtime, response)).toMatchObject({ user: { id: userId, email } })
      expect(await fixture.db.select().from(baAccount).where(eq(baAccount.providerId, 'github')))
        .toMatchObject([{ userId, accountId: '730001' }])
    })
  }

  it('refuses a verified same-email implicit link without changing the local identity or session set', async () => {
    const fixture = await setup(true)
    const email = 'existing-explicit@example.test'
    const userId = await fixture.localUser(email)
    const originalSessions = await fixture.db.select({ id: baSession.id }).from(baSession).orderBy(baSession.id)
    githubTransport({ id: 730002, email })
    const response = await callback(fixture.runtime)
    expect(new URL(response.headers.get('location')!).searchParams.get('error')).toBe('account_not_linked')
    expect(await fixture.db.select().from(baAccount).where(eq(baAccount.providerId, 'github'))).toEqual([])
    expect(await fixture.db.select({ id: baSession.id }).from(baSession).orderBy(baSession.id)).toEqual(originalSessions)
    expect(await fixture.db.select({ id: platformAccounts.id, email: platformAccounts.email, verified: platformAccounts.emailVerified })
      .from(platformAccounts)).toEqual([{ id: userId, email, verified: true }])
    expect(await callbackSubject(fixture.runtime, response)).toBeNull()
  })

  it('allows a new provider identity to create its own user with implicit linking disabled', async () => {
    const fixture = await setup(true)
    const email = 'new-provider@example.test'
    githubTransport({ id: 730003, email })
    const response = await callback(fixture.runtime)
    expect(response.headers.get('location')).toBe(completeURL)
    const current = await callbackSubject(fixture.runtime, response)
    expect(current?.user.email).toBe(email)
    expect(await fixture.db.select().from(platformAccounts)).toHaveLength(1)
    expect(await fixture.db.select().from(baAccount)).toMatchObject([{ userId: current!.user.id, providerId: 'github', accountId: '730003' }])
  })

  it('preserves an existing provider subject when its new email matches another verified local user', async () => {
    const fixture = await setup(true)
    const identity = { id: 730004, email: 'original-provider@example.test' }
    githubTransport(identity)
    const first = await callback(fixture.runtime)
    const original = await callbackSubject(fixture.runtime, first)
    expect(original?.user.id).toBeTruthy()
    const otherEmail = 'other-local@example.test'
    const otherId = await fixture.localUser(otherEmail)
    identity.email = otherEmail
    const returning = await callback(fixture.runtime)
    expect(returning.headers.get('location')).toBe(completeURL)
    expect(await callbackSubject(fixture.runtime, returning)).toMatchObject({
      user: { id: original!.user.id, email: 'original-provider@example.test' },
    })
    expect(await fixture.db.select().from(baAccount).where(eq(baAccount.providerId, 'github')))
      .toMatchObject([{ userId: original!.user.id, accountId: '730004' }])
    expect(original!.user.id).not.toBe(otherId)
    expect(await fixture.db.select().from(platformAccounts)).toHaveLength(2)
  })

  it('allows authenticated explicit linking through the maintained callback', async () => {
    const fixture = await setup(true)
    const email = 'authenticated-link@example.test'
    const userId = await fixture.localUser(email)
    const session = await fixture.runtime.engine.signIn({ email, password: 'Password-123!' })
    githubTransport({ id: 730005, email })
    const response = await callback(fixture.runtime, session.accessToken)
    expect(response.headers.get('location')).toBe(completeURL)
    expect(await fixture.db.select().from(baAccount).where(eq(baAccount.providerId, 'github')))
      .toMatchObject([{ userId, accountId: '730005' }])
    expect(await fixture.db.select().from(platformAccounts)).toHaveLength(1)
    expect(await fixture.runtime.engine.verifySession(session.accessToken)).toMatchObject({ userId })
  })
})
