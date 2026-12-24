import { eq, sql } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { createPgliteClient } from '@openprim/db/pglite'
import { createCustomEngine, type PasswordHasher } from './engine.js'
import { authUsers, customAuthSchema, userSessions } from './schema.js'
import { CREATE_AUTH_USERS, CREATE_SERVICE_TOKENS, CREATE_USER_SESSIONS } from './test-ddl.js'

// A sign-in verifies the password, then inserts the session. Whatever ends sessions in between (a password reset, a
// sign-out everywhere, a role change, a disable) must win: the session row is written only if the user's session
// version, password hash and status are still the ones the password was checked against.

type Db = ReturnType<typeof createPgliteClient>

async function setup(duringVerify: (db: Db, userId: string) => Promise<void>) {
  const db = createPgliteClient({ schema: customAuthSchema })
  await db.execute(CREATE_AUTH_USERS)
  await db.execute(CREATE_USER_SESSIONS)
  await db.execute(CREATE_SERVICE_TOKENS)
  let userId = ''
  let armed = false
  const passwordHasher = {
    hash: async (password: string) => 'port$' + password,
    verify: async (password: string, stored: string) => {
      if (armed) await duringVerify(db, userId)
      return { ok: stored === 'port$' + password, rehashNeeded: false }
    },
  } satisfies PasswordHasher
  const engine = createCustomEngine({ db, jwtSecrets: ['race-secret'], passwordHasher })
  userId = (await engine.createUser({ email: 'dana@example.com', password: 'correct horse battery', roles: ['agent'] })).userId
  armed = true
  return { db, engine, userId }
}

const sessionsOf = async (db: Db, userId: string) => db.select().from(userSessions).where(eq(userSessions.userId, userId))
const credentials = { email: 'dana@example.com', password: 'correct horse battery' }

describe('signIn against a concurrent session end', () => {
  it('signs in when nothing changes between the check and the insert', async () => {
    const { db, engine, userId } = await setup(async () => undefined)
    await expect(engine.signIn(credentials)).resolves.toMatchObject({ principal: { userId } })
    expect(await sessionsOf(db, userId)).toHaveLength(1)
  })

  it('makes no session when the session version moved (sign out everywhere, a role change)', async () => {
    const { db, engine, userId } = await setup(async (q, id) => {
      await q.update(authUsers).set({ sessionVersion: sql`${authUsers.sessionVersion} + 1` }).where(eq(authUsers.id, id))
    })
    await expect(engine.signIn(credentials)).rejects.toMatchObject({ name: 'InvalidSessionError' })
    expect(await sessionsOf(db, userId)).toHaveLength(0)
  })

  it('makes no session when the password changed (a reset)', async () => {
    const { db, engine, userId } = await setup(async (q, id) => {
      await q.update(authUsers).set({ passwordHash: 'port$a new password' }).where(eq(authUsers.id, id))
    })
    await expect(engine.signIn(credentials)).rejects.toMatchObject({ name: 'InvalidSessionError' })
    expect(await sessionsOf(db, userId)).toHaveLength(0)
  })

  it('makes no session when the user was disabled', async () => {
    const { db, engine, userId } = await setup(async (q, id) => {
      await q.update(authUsers).set({ status: 'disabled' }).where(eq(authUsers.id, id))
    })
    await expect(engine.signIn(credentials)).rejects.toMatchObject({ name: 'InvalidSessionError' })
    expect(await sessionsOf(db, userId)).toHaveLength(0)
  })
})
