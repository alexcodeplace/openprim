import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { createPgliteClient } from '@openprim/db/pglite'
import { isTransactionCapabilityError } from '@openprim/db'
import { UserActivationError, isUserActivationError } from '../index.js'
import { createCustomEngine } from './engine.js'
import { customAuthSchema, authUsers, userSessions, serviceTokens, authUsersCreationSql, userSessionsCreationSql, serviceTokensCreationSql } from './schema.js'

const settings = { schema: customAuthSchema, jwtSecrets: ['native-reactivation-fixture'], pepper: { currentVersion: 'v1', secrets: { v1: 'original-reactivation-pepper' } } }
let db: ReturnType<typeof createPgliteClient<typeof customAuthSchema>>
beforeAll(async () => {
  db = createPgliteClient({ schema: customAuthSchema })
  for (const statement of [authUsersCreationSql(), userSessionsCreationSql(), serviceTokensCreationSql()]) await db.execute(sql.raw(statement))
})
beforeEach(async () => { await db.execute(sql`TRUNCATE auth_users,user_sessions,service_tokens CASCADE`) })
afterAll(async () => { await db.$client.close() })
const engine = () => createCustomEngine({ ...settings, db })
const credentials = { email: 'enabled@example.com', password: 'existing-password-for-native-proof' }

describe('native user reactivation', () => {
  it('allows a fresh native login without reviving any prior credential or rewriting identity', async () => {
    const api = engine(), { userId } = await api.createUser({ ...credentials, roles: ['editor'] })
    const old = await api.signIn(credentials), token = await api.keys.issue({ userId, label: 'before-disable' })
    await api.disableUser(userId)
    const [disabled] = await db.select().from(authUsers).where(eq(authUsers.id, userId))
    const during = await api.keys.issue({ userId, label: 'while-disabled' })
    expect(await api.keys.verify(during.key)).toBeNull()
    await api.enableUser(userId)
    const [active] = await db.select().from(authUsers).where(eq(authUsers.id, userId))
    expect(active).toEqual({ ...disabled, status: 'active', sessionVersion: disabled!.sessionVersion + 1 })
    expect(await api.verifySession(old.accessToken)).toBeNull()
    expect(await api.refresh(old.refreshToken)).toBeNull()
    expect(await api.keys.verify(token.key)).toBeNull()
    expect(await api.keys.verify(during.key)).toBeNull()
    expect((await db.select().from(userSessions)).every(row => row.status === 'revoked')).toBe(true)
    expect((await db.select().from(serviceTokens)).every(row => row.status === 'revoked')).toBe(true)
    const fresh = await api.signIn(credentials)
    expect(fresh.principal).toMatchObject({ userId, roles: ['editor'] })
    expect(await api.verifySession(fresh.accessToken)).toEqual(fresh.principal)
    await api.enableUser(userId)
    expect((await db.select().from(authUsers).where(eq(authUsers.id, userId)))[0]).toEqual(active)
    expect(await api.verifySession(fresh.accessToken)).toEqual(fresh.principal)
  })
  it('does not affect another user and performs no writes for already-active identities', async () => {
    const api = engine(), target = await api.createUser(credentials)
    const other = await api.createUser({ email: 'other@example.com', password: credentials.password, roles: ['admin'] })
    const session = await api.signIn({ email: 'other@example.com', password: credentials.password })
    const pat = await api.keys.issue({ userId: other.userId, label: 'other' })
    const users = await db.select().from(authUsers)
    await api.enableUser(target.userId)
    expect(await db.select().from(authUsers)).toEqual(users)
    await api.disableUser(target.userId); await api.enableUser(target.userId)
    expect(await api.verifySession(session.accessToken)).toEqual(session.principal)
    expect((await api.keys.verify(pat.key))?.userId).toBe(other.userId)
  })
  it('rolls reactivation back with its caller transaction and refuses a retained expired capability', async () => {
    const api = engine(), { userId } = await api.createUser(credentials)
    await api.disableUser(userId)
    const [before] = await db.select().from(authUsers).where(eq(authUsers.id, userId))
    await expect(db.transaction(async tx => {
      await createCustomEngine({ ...settings, db: tx }).enableUser(userId)
      expect((await tx.select().from(authUsers).where(eq(authUsers.id, userId)))[0]?.status).toBe('active')
      throw new Error('caller rollback')
    })).rejects.toThrow('caller rollback')
    expect((await db.select().from(authUsers).where(eq(authUsers.id, userId)))[0]).toEqual(before)
    const retained = await db.transaction(async tx => createCustomEngine({ ...settings, db: tx }))
    await expect(retained.enableUser(userId)).rejects.toSatisfy(isTransactionCapabilityError)
  })
  it('rejects malformed, missing and unknown stored state without permission fallback', async () => {
    const api = engine()
    for (const value of ['', ' ', ' bad', 'bad\nvalue', 'x'.repeat(257), '\ud800']) {
      await expect(api.enableUser(value)).rejects.toMatchObject({ code: 'AUTH_ACTIVATION_INVALID_INPUT', field: 'userId' })
    }
    await expect(api.enableUser('absent-native-user')).rejects.toMatchObject({ code: 'AUTH_ACTIVATION_NOT_FOUND' })
    const { userId } = await api.createUser(credentials)
    await db.update(authUsers).set({ status: 'invalid-fixture-state' }).where(eq(authUsers.id, userId))
    await expect(api.enableUser(userId)).rejects.toMatchObject({ code: 'AUTH_ACTIVATION_INTEGRITY' })
    expect((await db.select().from(authUsers))[0]?.status).toBe('invalid-fixture-state')
  })
  it('provides an exact structural typed error without leaking raw backend inputs', () => {
    for (const code of ['AUTH_ACTIVATION_INVALID_INPUT','AUTH_ACTIVATION_NOT_FOUND','AUTH_ACTIVATION_INTEGRITY','AUTH_ACTIVATION_UNAVAILABLE'] as const) {
      const error = new UserActivationError(code)
      expect(isUserActivationError(error)).toBe(true)
      expect(isUserActivationError({ name: error.name, code: error.code, message: error.message, field: error.field })).toBe(true)
      expect(isUserActivationError({ ...error, message: 'private-query' })).toBe(false)
    }
    expect(isUserActivationError(null)).toBe(false)
  })
})
