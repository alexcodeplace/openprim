import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import { pgTable, text } from 'drizzle-orm/pg-core'
import { createPgliteClient } from '@openprim/db/pglite'
import { isTransactionCapabilityError } from '@openprim/db'
import { createCustomEngine } from './engine.js'
import { customAuthSchema, authUsers, userSessions, authUsersCreationSql, userSessionsCreationSql, serviceTokensCreationSql } from './schema.js'

const profile = pgTable('auth_transaction_profile', {
  userId: text('user_id').primaryKey().references(() => authUsers.id),
  name: text('name').notNull(),
})
const schema = { ...customAuthSchema, profile }
const settings = { schema, jwtSecrets: ['transaction-contract-fixture-key'],
  pepper: { currentVersion: 'v1', secrets: { v1: 'transaction-fixture-pepper' } } }
let db: ReturnType<typeof createPgliteClient<typeof schema>>
beforeAll(async () => {
  db = createPgliteClient({ schema })
  for (const statement of [authUsersCreationSql(), userSessionsCreationSql(), serviceTokensCreationSql(),
    'CREATE TABLE auth_transaction_profile(user_id text PRIMARY KEY REFERENCES auth_users(id),name text NOT NULL)']) {
    await db.execute(sql.raw(statement))
  }
})
beforeEach(async () => { await db.execute(sql`TRUNCATE auth_users,auth_transaction_profile,user_sessions,service_tokens CASCADE`) })
afterAll(async () => { await db.$client.close() })

describe('custom engine authentic transaction composition', () => {
  it('commits native user and host profile together, retaining actual password and session behavior', async () => {
    const user = await db.transaction(async tx => {
      const scoped = createCustomEngine({ ...settings, db: tx })
      const created = await scoped.createUser({ email: 'Atomic@Example.com', password: 'actual-example-password', roles: ['admin'] })
      await tx.insert(profile).values({ userId: created.userId, name: 'Atomic owner' })
      return created
    })
    const original = createCustomEngine({ ...settings, db })
    const signed = await original.signIn({ email: 'atomic@example.com', password: 'actual-example-password' })
    expect(signed.principal).toMatchObject({ userId: user.userId, roles: ['admin'] })
    expect(await original.verifySession(signed.accessToken)).toEqual(signed.principal)
    expect(await db.select().from(profile)).toEqual([{ userId: user.userId, name: 'Atomic owner' }])
  })

  it('rolls back the native user when a later host profile write fails', async () => {
    await expect(db.transaction(async tx => {
      const scoped = createCustomEngine({ ...settings, db: tx })
      const user = await scoped.createUser({ email: 'rollback@example.com', password: 'actual-example-password' })
      await tx.insert(profile).values({ userId: user.userId, name: 'Owner' })
      await tx.insert(profile).values({ userId: user.userId, name: 'Must fail duplicate' })
    })).rejects.toBeDefined()
    expect(await db.select().from(authUsers)).toHaveLength(0)
    expect(await db.select().from(profile)).toHaveLength(0)
  })

  it('rolls back nested native password revocation with the enclosing host operation', async () => {
    const engine = createCustomEngine({ ...settings, db })
    const created = await engine.createUser({ email: 'reset@example.com', password: 'original-example-password' })
    const before = await engine.signIn({ email: 'reset@example.com', password: 'original-example-password' })
    await expect(db.transaction(async tx => {
      const scoped = createCustomEngine({ ...settings, db: tx })
      await scoped.setPassword(created.userId, 'replacement-example-password')
      throw new Error('fixture host write failure')
    })).rejects.toThrow('fixture host write failure')
    expect(await engine.verifySession(before.accessToken)).toEqual(before.principal)
    expect((await engine.signIn({ email: 'reset@example.com', password: 'original-example-password' })).principal.userId).toBe(created.userId)
    await db.transaction(async tx => {
      await createCustomEngine({ ...settings, db: tx }).setPassword(created.userId, 'replacement-example-password')
      await tx.insert(profile).values({ userId: created.userId, name: 'Reset committed' })
    })
    expect(await engine.verifySession(before.accessToken)).toBeNull()
    expect(await engine.refresh(before.refreshToken)).toBeNull()
    expect((await db.select().from(userSessions).where(eq(userSessions.userId, created.userId))).every(row => row.status === 'revoked')).toBe(true)
    expect((await engine.signIn({ email: 'reset@example.com', password: 'replacement-example-password' })).principal.userId).toBe(created.userId)
  })

  it('does not let a retained scoped engine operate after its transaction ends', async () => {
    const scoped = await db.transaction(async tx => createCustomEngine({ ...settings, db: tx }))
    await expect(scoped.createUser({ email: 'late@example.com', password: 'actual-example-password' })).rejects.toSatisfy(isTransactionCapabilityError)
    expect(await db.select().from(authUsers)).toHaveLength(0)
  })
})
