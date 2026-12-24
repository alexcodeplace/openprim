import { sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createPgliteClient } from '@openprim/db/pglite'
import { createCustomAuth, customAuthSchema, pushSchema } from './index.js'

const origin = 'https://app.example.com'
const roles = { viewer: ['content.read'], editor: ['content.publish'], admin: ['users.manage'] }

/** A browser: it keeps the cookies of every answer and sends them with the next request. */
function browser() {
  const jar = new Map<string, string>()
  return {
    jar,
    request: (method = 'GET') => ({
      method, headers: new Headers({ origin, cookie: [...jar].map(([name, value]) => `${name}=${value}`).join('; ') }),
    }),
    take(answer: Headers) {
      for (const cookie of answer.getSetCookie()) {
        const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie)!
        if (value) jar.set(name!, value)
        else jar.delete(name!)
      }
    },
  }
}

async function setup() {
  const db = createPgliteClient({ schema: customAuthSchema })
  await pushSchema(db)
  const auth = createCustomAuth({ db, origin, roles, jwtSecrets: ['fixture-only signing key'], pepper: 'fixture-only pepper' })
  const { userId } = await auth.createUser({ email: 'ann@example.com', password: 'pw', roles: ['editor'] })
  const visit = browser()
  /** Sends a request with the cookies of the browser and keeps those of the answer. */
  const send = async <T>(call: (request: ReturnType<typeof visit.request>, answer: Headers) => Promise<T>, method?: string): Promise<T> => {
    const answer = new Headers()
    try {
      return await call(visit.request(method), answer)
    } finally {
      visit.take(answer)
    }
  }
  const signIn = () => send((request, answer) => auth.signIn(request, { email: 'ann@example.com', password: 'pw' }, answer), 'POST')
  return { db, auth, userId, visit, send, signIn }
}

describe('createCustomAuth', () => {
  it('signs in, stays signed in and signs out', async () => {
    const { auth, userId, visit, send, signIn } = await setup()
    const ann = { userId, sessionId: expect.any(String), roles: ['viewer', 'editor'], capabilities: ['content.read', 'content.publish'] }
    expect(await signIn()).toEqual(ann)
    expect(await send((request, answer) => auth.require(request, 'editor', answer), 'POST')).toEqual(ann)
    await expect(send((request, answer) => auth.require(request, 'admin', answer))).rejects.toMatchObject({ name: 'RoleDeniedError' })

    visit.jar.set('access_token', 'its time is over')
    const before = visit.jar.get('refresh_token')
    expect(await send((request, answer) => auth.getSession(request, answer))).toEqual(ann)
    expect(visit.jar.get('refresh_token')).not.toBe(before)
    expect(await send((request, answer) => auth.getSession(request, answer))).toEqual(ann)

    const tokens = new Map(visit.jar)
    await send((request, answer) => auth.signOut(request, answer), 'POST')
    expect(visit.jar.size).toBe(0)
    for (const [name, value] of tokens) visit.jar.set(name, value)
    expect(await send((request, answer) => auth.getSession(request, answer))).toBeNull()
    expect(visit.jar.size).toBe(0)
  })

  it('signs somebody in without a password, and out when their sessions end', async () => {
    const { auth, userId, send } = await setup()
    expect(await send((_request, answer) => auth.startSession(userId, answer))).toMatchObject({ userId, roles: ['viewer', 'editor'] })
    expect(await send((request, answer) => auth.getSession(request, answer))).toMatchObject({ userId })
    await auth.endSessions(userId)
    expect(await send((request, answer) => auth.getSession(request, answer))).toBeNull()
  })

  it('takes a key for scripts instead of a session', async () => {
    const { auth, userId } = await setup()
    const { id, key } = await auth.keys.issue({ userId, label: 'agent' })
    const request = { method: 'POST', headers: new Headers({ authorization: `Bearer ${key}` }) }
    expect(await auth.require(request, 'editor', new Headers())).toEqual({
      userId, sessionId: `svc:${id}`, roles: ['viewer', 'editor'], capabilities: ['content.read', 'content.publish'],
    })
    await auth.keys.revoke({ id, userId })
    expect(await auth.getSession(request, new Headers())).toBeNull()
  })

  it('tells a database that fails from a visitor who is not signed in', async () => {
    const { db, auth, visit, signIn } = await setup()
    await signIn()
    await db.execute(sql`ALTER TABLE user_sessions RENAME TO sessions_away`)
    await expect(auth.getSession(visit.request(), new Headers())).rejects.toMatchObject({ code: 'AUTH_SESSION_CHECK_FAILED' })
    for (const token of ['x', 'a.b.c', '%E0%A4%A']) {
      expect(await auth.getSession({ method: 'GET', headers: new Headers({ authorization: `Bearer ${token}` }) }, new Headers())).toBeNull()
    }
  })

  it('gives and asks only for roles that are on the list', async () => {
    const { auth, userId } = await setup()
    const boss = ['boss'] as unknown as ['admin']
    await expect(auth.createUser({ email: 'bob@example.com', roles: boss })).rejects.toThrow('"boss" is not one of your roles')
    await expect(auth.setUserRoles(userId, boss)).rejects.toThrow(TypeError)
    await expect(auth.disableUser(userId, { keepOne: boss[0] })).rejects.toThrow(TypeError)
    expect((await auth.listUsers()).items).toMatchObject([{ userId, roles: ['editor'], status: 'active' }])
    await auth.setUserRoles(userId, ['admin'])
    await expect(auth.disableUser(userId, { keepOne: 'admin' })).rejects.toMatchObject({ code: 'AUTH_LAST_OF_ROLE' })
  })

  it('gives nothing for roles in the database that can not be read, to a session, a renewed one and a key', async () => {
    const { db, userId, visit, send } = await setup()
    const auth = createCustomAuth({ db, origin, roles: { user: ['content.read'], admin: [] }, jwtSecrets: ['fixture-only signing key'], pepper: 'fixture-only pepper' })
    const { key } = await auth.keys.issue({ userId, label: 'agent' })
    const script = { method: 'GET', headers: new Headers({ authorization: `Bearer ${key}` }) }
    const nothing = { userId, roles: [], capabilities: [] }
    for (const stored of ['admin', '"admin"', '{"0":"admin"}', '["admin"', '[["admin"]]', '']) {
      await db.execute(sql`UPDATE auth_users SET roles = ${stored}`)
      expect(await send((_request, answer) => auth.startSession(userId, answer)), stored).toMatchObject(nothing)
      expect(await send((request, answer) => auth.getSession(request, answer)), stored).toMatchObject(nothing)
      visit.jar.set('access_token', 'its time is over')
      expect(await send((request, answer) => auth.getSession(request, answer)), stored).toMatchObject(nothing)
      expect(await auth.getSession(script, new Headers()), stored).toMatchObject(nothing)
    }
  })

  it('lets nobody in whose account is not active, also with a session that could be renewed', async () => {
    const { db, auth, userId, visit, send, signIn } = await setup()
    await signIn()
    await db.execute(sql`UPDATE auth_users SET status = 'on hold'`)
    expect(visit.jar.size).toBe(2)
    expect(await send((request, answer) => auth.getSession(request, answer))).toBeNull()
    expect(visit.jar.size).toBe(0)
    await expect(signIn()).rejects.toMatchObject({ reason: 'bad_credentials' })
    await expect(auth.startSession(userId, new Headers())).rejects.toMatchObject({ reason: 'user_disabled' })
    expect(await auth.checkPassword(userId, 'pw')).toBe(false)
    expect(await auth.getUser({ userId })).toMatchObject({ status: 'disabled' })
    expect((await auth.listUsers({ status: 'active' })).items).toEqual([])
  })

  it('gives nothing to a user without a role on the list', async () => {
    const { auth, send } = await setup()
    const { userId } = await auth.createUser({ email: 'new@example.com' })
    expect(await auth.getUser({ userId })).toMatchObject({ roles: ['user'] })
    expect(await send((_request, answer) => auth.startSession(userId, answer))).toMatchObject({ roles: [], capabilities: [] })
  })
})
