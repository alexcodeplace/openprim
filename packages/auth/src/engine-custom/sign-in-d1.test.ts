import type { TransactionalDatabase } from '@openprim/db'
import { createD1Client } from '@openprim/db/sqlite/d1'
import { sql } from 'drizzle-orm'
import { Miniflare } from 'miniflare'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCustomEngine, customAuthSchema, type PasswordHasher } from './index.js'
import { GRACE_WINDOW_MS } from './refresh.js'
import { authUsers, authUsersCreationSql, serviceTokens, serviceTokensCreationSql, userSessionsCreationSql } from './schema.js'
import { issueServiceToken } from './service-token.js'

describe('custom auth sign-in on native D1', () => {
  const credentials = { email: 'editor@example.test', password: 'fixture-only password' }
  let worker: Miniflare
  let db: ReturnType<typeof createD1Client<typeof customAuthSchema>>

  beforeAll(async () => {
    worker = new Miniflare({
      modules: true,
      script: 'export default { fetch: () => new Response("ready") }',
      d1Databases: { AUTH: 'auth-sign-in' },
    })
    db = createD1Client(await worker.getD1Database('AUTH'), { schema: customAuthSchema })
    for (const ddl of [authUsersCreationSql(), userSessionsCreationSql(), serviceTokensCreationSql()]) {
      await db.execute(sql.raw(ddl.replaceAll('timestamptz', 'text')))
    }
  })

  beforeEach(async () => {
    await db.execute(sql`delete from user_sessions`)
    await db.execute(sql`delete from service_tokens`)
    await db.execute(sql`delete from auth_users`)
  })

  afterAll(async () => worker?.dispose())

  function connect(passwordHasher?: PasswordHasher) {
    // The existing host bridge uses only query methods for issuance. D1 exposes no callback transaction.
    const hostBridge = db as unknown as TransactionalDatabase<typeof customAuthSchema>
    const config = { db: hostBridge, jwtSecrets: ['fixture-only signing key'] }
    return passwordHasher
      ? createCustomEngine({ ...config, passwordHasher })
      : createCustomEngine({ ...config, pepper: { currentVersion: 'v1', secrets: { v1: 'fixture-only pepper' } } })
  }

  it('stores a guarded session and verifies its signed access token', async () => {
    const engine = connect()
    const { userId } = await engine.createUser({ ...credentials, roles: ['editor'] })
    const result = await engine.signIn(credentials)
    expect(result.principal).toMatchObject({ userId, roles: ['editor'] })
    expect(await engine.verifySession(result.accessToken)).toEqual(result.principal)
    const rows = await db.execute<{ user_id: string; status: string; expires_at: string }>(sql`
      select user_id, status, expires_at from user_sessions where id = ${result.principal.sessionId}
    `)
    expect(rows).toMatchObject([{ user_id: userId, status: 'active' }])
    const expiry = rows[0]!.expires_at
    expect(expiry).toBe(new Date(expiry).toISOString())
    expect(Date.parse(expiry)).toBeGreaterThan(Date.now())
  })

  it.each([
    ['session version', sql`session_version = session_version + 1`],
    ['roles', sql`roles = '["viewer"]'`],
    ['password hash', sql`password_hash = 'replacement'`],
    ['status', sql`status = 'disabled'`],
  ] as const)('rejects issuance when the %s changes after the credential check', async (_field, assignment) => {
    let userId = ''
    const engine = connect({
      hash: async password => `fixture:${password}`,
      verify: async (password, stored) => {
        const ok = stored === `fixture:${password}`
        await db.execute(sql`update auth_users set ${assignment} where id = ${userId}`)
        return { ok, rehashNeeded: false }
      },
    })
    userId = (await engine.createUser({ ...credentials, roles: ['editor'] })).userId
    await expect(engine.signIn(credentials)).rejects.toMatchObject({ name: 'InvalidSessionError', reason: 'session_ended' })
    expect(await db.execute(sql`select id from user_sessions`)).toHaveLength(0)
  })

  it('rotates a live refresh, honors the grace window, and ends only the signed-out session', async () => {
    const engine = connect()
    await engine.createUser({ ...credentials, roles: ['editor'] })
    const first = await engine.signIn(credentials)
    const second = await engine.signIn(credentials)
    const rotated = (await engine.refresh(first.refreshToken))!
    expect(typeof rotated.refreshToken).toBe('string')
    expect(rotated.refreshToken).not.toBe(first.refreshToken)
    expect(await engine.verifySession(rotated.accessToken)).toEqual(first.principal)
    const grace = await engine.refresh(first.refreshToken)
    expect(grace?.principal).toEqual(first.principal)
    expect(grace?.refreshToken).toBeUndefined()
    await engine.signOut(first.principal.sessionId)
    expect(await engine.verifySession(rotated.accessToken)).toBeNull()
    expect(await engine.refresh(rotated.refreshToken!)).toBeNull()
    expect(await engine.verifySession(second.accessToken)).toEqual(second.principal)
  })

  async function withToken() {
    const engine = connect()
    const { userId } = await engine.createUser({ ...credentials, roles: ['editor'] })
    const session = await engine.signIn(credentials)
    const bridge = db as unknown as TransactionalDatabase<typeof customAuthSchema>
    const { id } = await issueServiceToken(bridge, { authUsers, serviceTokens }, { userId, label: 'ci' })
    const works = async () => {
      const [token] = await db.execute<{ status: string }>(sql`select status from service_tokens where id = ${id}`)
      return [Boolean(await engine.verifySession(session.accessToken)), Boolean(await engine.refresh(session.refreshToken)), token?.status === 'active']
    }
    return { engine, userId, works }
  }

  it('sets a new password and ends all sessions and tokens in one batch', async () => {
    const { engine, userId, works } = await withToken()
    await engine.setPassword(userId, 'another password')
    expect(await works()).toEqual([false, false, false])
    await expect(engine.signIn(credentials)).rejects.toMatchObject({ reason: 'bad_credentials' })
    await expect(engine.signIn({ ...credentials, password: 'another password' })).resolves.toMatchObject({ principal: { userId } })
  })

  it('ends the sessions and leaves the tokens alone when you say so, and disables an account', async () => {
    const { engine, userId, works } = await withToken()
    await engine.endSessions(userId, { keepTokens: true })
    expect(await works()).toEqual([false, false, true])
    await engine.disableUser(userId)
    expect(await works()).toEqual([false, false, false])
    await expect(engine.signIn(credentials)).rejects.toMatchObject({ reason: 'bad_credentials' })
    await expect(engine.endSessions('nobody')).rejects.toMatchObject({ name: 'UserNotFoundError' })
  })

  it('manages users: finds, lists, invites, keeps the last administrator and enables again', async () => {
    const engine = connect()
    const ann = (await engine.createUser({ email: 'ann@example.test', password: 'pw', roles: ['admin'] })).userId
    const bob = (await engine.createUser({ email: 'bob@example.test', roles: ['Admin'] })).userId
    await expect(engine.createUser({ email: 'Ann@example.test', password: 'pw' })).rejects.toMatchObject({ code: 'AUTH_EMAIL_TAKEN' })
    expect(await engine.getUser({ email: 'bob@example.test' })).toMatchObject({ id: bob, roles: ['Admin'], status: 'active' })
    expect((await engine.listUsers({ role: 'admin' })).users.map(({ id }) => id)).toEqual([ann])

    await expect(engine.disableUser(ann, { keepOne: 'admin' })).rejects.toMatchObject({ code: 'AUTH_LAST_OF_ROLE' })
    await expect(engine.setUserRoles(ann, ['editor'], { keepOne: 'admin' })).rejects.toMatchObject({ code: 'AUTH_LAST_OF_ROLE' })
    const session = await engine.startSession(ann)
    expect(await engine.verifySession(session.accessToken)).toEqual(session.principal)
    await engine.setUserRoles(bob, ['admin'], { keepOne: 'admin' })
    await engine.disableUser(ann, { keepOne: 'admin' })
    expect(await engine.verifySession(session.accessToken)).toBeNull()
    await expect(engine.disableUser('nobody', { keepOne: 'admin' })).rejects.toMatchObject({ name: 'UserNotFoundError' })

    await engine.enableUser(ann)
    await engine.enableUser(ann)
    expect(await engine.getUser({ id: ann })).toMatchObject({ status: 'active' })
    expect(await sessionVersion(ann)).toBe(2)
    expect(await engine.refresh(session.refreshToken)).toBeNull()
    await expect(engine.enableUser('nobody')).rejects.toMatchObject({ code: 'AUTH_ACTIVATION_NOT_FOUND' })
  })

  async function replayFixture() {
    const engine = connect()
    const { userId } = await engine.createUser({ ...credentials, roles: ['editor'] })
    const first = await engine.signIn(credentials)
    const rotated = (await engine.refresh(first.refreshToken))!
    const expiredGrace = new Date(Date.now() - GRACE_WINDOW_MS - 1_000).toISOString()
    await db.execute(sql`update user_sessions set last_refreshed_at = ${expiredGrace} where id = ${first.principal.sessionId}`)
    return { engine, userId, first, rotated }
  }

  async function sessionVersion(userId: string) {
    const [user] = await db.execute<{ session_version: number }>(sql`select session_version from auth_users where id = ${userId}`)
    return user?.session_version
  }

  it('revokes every account session including a device created after the replay was observed', async () => {
    const { engine, userId, first, rotated } = await replayFixture()
    const executeBatch = db.batch.bind(db)
    const batch = vi.spyOn(db, 'batch').mockImplementationOnce(async items => {
      await engine.signIn(credentials)
      return executeBatch(items)
    })
    try {
      await expect(engine.refresh(first.refreshToken)).resolves.toBeNull()
      expect(batch).toHaveBeenCalledTimes(1)
      expect(await sessionVersion(userId)).toBe(1)
      expect(await db.execute(sql`select status from user_sessions where user_id = ${userId}`))
        .toEqual([{ status: 'revoked' }, { status: 'revoked' }])
      expect(await engine.verifySession(rotated.accessToken)).toBeNull()
      expect(await engine.refresh(rotated.refreshToken!)).toBeNull()
    } finally {
      batch.mockRestore()
    }
  })

  it('leaves a different active device alone when the replayed session ended before the batch', async () => {
    const { engine, userId, first } = await replayFixture()
    const second = await engine.signIn(credentials)
    const executeBatch = db.batch.bind(db)
    const batch = vi.spyOn(db, 'batch').mockImplementationOnce(async items => {
      await engine.signOut(first.principal.sessionId)
      return executeBatch(items)
    })
    try {
      await expect(engine.refresh(first.refreshToken)).resolves.toBeNull()
      expect(batch).toHaveBeenCalledTimes(1)
      expect(await sessionVersion(userId)).toBe(0)
      expect(await engine.verifySession(second.accessToken)).toEqual(second.principal)
    } finally {
      batch.mockRestore()
    }
  })

  it('rolls back the version increment if revocation fails inside the native batch', async () => {
    const { engine, userId, first, rotated } = await replayFixture()
    await db.execute(sql`create trigger test_revoke_failure before update of status on user_sessions
      when new.status = 'revoked' begin select raise(abort, 'test revoke failure'); end`)
    try {
      await expect(engine.refresh(first.refreshToken)).rejects.toMatchObject({ code: 'd1-batch' })
      expect(await sessionVersion(userId)).toBe(0)
      expect(await engine.verifySession(rotated.accessToken)).toEqual(first.principal)
    } finally {
      await db.execute(sql`drop trigger test_revoke_failure`)
    }
  })
})
