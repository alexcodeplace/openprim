import { sha256 } from '@openprim/util/crypto'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { startNativeProofDatabase } from '../../../../tools/native-financial-proof-db.mjs'
import { createCustomEngine, type PasswordHasher } from './engine.js'
import { authUsers, customAuthSchema, userSessions } from './schema.js'
import { GRACE_WINDOW_MS, rotateRefreshToken } from './refresh.js'
import { CREATE_AUTH_USERS, CREATE_SERVICE_TOKENS, CREATE_USER_SESSIONS } from './test-ddl.js'

// The session-ending races on a real PostgreSQL with two connections. The competing change is made on its own connection
// and left uncommitted; the sign-in (or the replay handling) is shown to be waiting on that connection's row lock with
// pg_blocking_pids, and only then is the change committed. So the change commits DURING the statement under test, not
// before it starts (a single-connection PGlite run can't produce this interleaving).

type Harness = Awaited<ReturnType<typeof startNativeProofDatabase<typeof customAuthSchema>>>
let pg: Harness
beforeAll(async () => {
  pg = await startNativeProofDatabase(customAuthSchema, async (db) => {
    await db.execute(CREATE_AUTH_USERS)
    await db.execute(CREATE_USER_SESSIONS)
    await db.execute(CREATE_SERVICE_TOKENS)
  })
}, 120_000)
afterAll(async () => { await pg?.stop() }, 30_000)

const passwordHasher = {
  hash: async (password: string) => 'port$' + password,
  verify: async (password: string, stored: string) => ({ ok: stored === 'port$' + password, rehashNeeded: false }),
} satisfies PasswordHasher
const engine = () => createCustomEngine({ db: pg.db, jwtSecrets: ['race-secret'], passwordHasher })
const PASSWORD = 'correct horse battery'

let n = 0
async function user() {
  n += 1
  const email = 'user' + n + '@example.com'
  const { userId } = await engine().createUser({ email, password: PASSWORD, roles: ['agent'] })
  return { email, userId }
}

const activeSessions = async (userId: string) =>
  (await pg.db.select({ id: userSessions.id, status: userSessions.status }).from(userSessions).where(eq(userSessions.userId, userId)))
    .filter((row) => row.status === 'active')

const open = new Set<() => Promise<void>>()
afterEach(async () => {
  for (const end of open) await end()
  open.clear()
})

/** Opens a transaction on a second connection. Test cleanup rolls back any transaction left open. */
async function holder() {
  const client = await pg.pool.connect()
  await client.query('begin')
  const pid = (await client.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]!.pid
  const end = async (how: 'commit' | 'rollback') => {
    open.delete(rollback)
    try { await client.query(how) } finally { client.release() }
  }
  const rollback = () => end('rollback')
  open.add(rollback)
  return {
    pid,
    query: (text: string, values: unknown[] = []) => client.query(text, values),
    commit: () => end('commit'),
    rollback,
  }
}

/** Waits until some other backend is blocked by `pid`. */
async function someoneWaitsOn(pid: number) {
  await vi.waitFor(async () => {
    const { rows } = await pg.pool.query<{ n: string }>('select count(*) as n from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [pid])
    expect(Number(rows[0]!.n)).toBeGreaterThan(0)
  }, { timeout: 10_000, interval: 10 })
}

const outcome = (work: Promise<unknown>) => work.then(() => 'signed in', (error: Error) => error.name)

describe('a sign-in against a session end that commits during its insert', () => {
  it('loses to a change that locked the user row (FOR UPDATE), swept the sessions and bumped the version', async () => {
    const { email, userId } = await user()
    const change = await holder()
    await change.query('select 1 from auth_users where id = $1 for update', [userId])
    await change.query("update user_sessions set status = 'revoked' where user_id = $1", [userId])
    await change.query('update auth_users set session_version = session_version + 1 where id = $1', [userId])
    const signIn = outcome(engine().signIn({ email, password: PASSWORD }))
    await someoneWaitsOn(change.pid)
    await change.commit()
    expect(await signIn).toBe('InvalidSessionError')
    expect(await activeSessions(userId)).toEqual([])
  })

  it('loses to a plain UPDATE of the user row (no FOR UPDATE), which a foreign key check alone does not wait for', async () => {
    const { email, userId } = await user()
    const change = await holder()
    await change.query("update user_sessions set status = 'revoked' where user_id = $1", [userId])
    await change.query('update auth_users set session_version = session_version + 1 where id = $1', [userId])
    const signIn = outcome(engine().signIn({ email, password: PASSWORD }))
    await someoneWaitsOn(change.pid)
    await change.commit()
    expect(await signIn).toBe('InvalidSessionError')
    expect(await activeSessions(userId)).toEqual([])
  })

  it('loses to a disable that commits during the insert', async () => {
    const { email, userId } = await user()
    const change = await holder()
    await change.query("update auth_users set status = 'disabled' where id = $1", [userId])
    const signIn = outcome(engine().signIn({ email, password: PASSWORD }))
    await someoneWaitsOn(change.pid)
    await change.commit()
    expect(await signIn).toBe('InvalidSessionError')
    expect(await activeSessions(userId)).toEqual([])
  })

  it('loses to a role change committed before its separate version bump', async () => {
    const { email, userId } = await user()
    const change = await holder()
    await change.query('update auth_users set roles = $2 where id = $1', [userId, '["user"]'])
    const signIn = outcome(engine().signIn({ email, password: PASSWORD }))
    await someoneWaitsOn(change.pid)
    await change.commit()
    expect(await signIn).toBe('InvalidSessionError')
    expect(await activeSessions(userId)).toEqual([])
  })

  it('wins against a change that is rolled back', async () => {
    const { email, userId } = await user()
    const change = await holder()
    await change.query('update auth_users set session_version = session_version + 1 where id = $1', [userId])
    const signIn = outcome(engine().signIn({ email, password: PASSWORD }))
    await someoneWaitsOn(change.pid)
    await change.rollback()
    expect(await signIn).toBe('signed in')
    expect(await activeSessions(userId)).toHaveLength(1)
  })
})
describe('a refresh-token replay', () => {
  const versionOf = async (userId: string) => (await pg.db.select({ sv: authUsers.sessionVersion }).from(authUsers).where(eq(authUsers.id, userId)))[0]!.sv

  /** A token that was replaced more than a minute ago. `arrived`: the browser has shown that it got the new one. */
  async function replayable({ arrived = true } = {}) {
    const { email, userId } = await user()
    const { refreshToken } = await engine().signIn({ email, password: PASSWORD })
    const rotated = await rotateRefreshToken(pg.db, customAuthSchema, refreshToken, ['race-secret'])
    if (rotated.kind !== 'rotated') throw new Error('Expected the initial refresh to rotate the token')
    await pg.db.update(userSessions)
      .set({ lastRefreshedAt: new Date(Date.now() - GRACE_WINDOW_MS - 1000), ...(arrived ? { unusedRefreshTokenHash: null } : {}) })
      .where(eq(userSessions.refreshTokenHash, await sha256(rotated.refreshToken)))
    return { email, userId, replayed: refreshToken, current: rotated.refreshToken }
  }

  it('gives one new token to two requests that come at once after an answer got lost', async () => {
    for (let round = 0; round < 10; round++) {
      const { userId, replayed } = await replayable({ arrived: false })
      const both = await Promise.all([1, 2].map(() => rotateRefreshToken(pg.db, customAuthSchema, replayed, ['race-secret'])))
      expect(both.map(({ kind }) => kind).sort()).toEqual(['grace', 'rotated'])
      expect(await activeSessions(userId)).toHaveLength(1)
    }
  })

  it('ends the sessions when both tokens are used at the same moment, whichever comes first', async () => {
    for (let round = 0; round < 10; round++) {
      const { userId, replayed, current } = await replayable({ arrived: false })
      const both = await Promise.all([replayed, current].map((token) => rotateRefreshToken(pg.db, customAuthSchema, token, ['race-secret'])))
      expect(both.map(({ kind }) => kind).sort()).toEqual(['reuse_detected', 'rotated'])
      expect(await activeSessions(userId)).toEqual([])
    }
  })

  it('also ends a session whose sign-in commits while the replay is being handled', async () => {
    const { userId, replayed } = await replayable()
    // A sign-in holding the user row (its insert's lock), which writes its session and commits only once the replay
    // handling is waiting on it.
    const signIn = await holder()
    await signIn.query('select 1 from auth_users where id = $1 for share', [userId])
    const replay = rotateRefreshToken(pg.db, customAuthSchema, replayed, ['race-secret'])
    await someoneWaitsOn(signIn.pid)
    await signIn.query("insert into user_sessions (id, user_id, refresh_token_hash, expires_at, status) values ($1, $2, 'late-hash', now() + interval '1 day', 'active')", [crypto.randomUUID(), userId])
    await signIn.commit()
    expect((await replay).kind).toBe('reuse_detected')
    expect(await activeSessions(userId)).toEqual([])
  })

  it('of a token whose session was already revoked leaves the sessions made since alone', async () => {
    const { email, userId, replayed } = await replayable()
    expect((await rotateRefreshToken(pg.db, customAuthSchema, replayed, ['race-secret'])).kind).toBe('reuse_detected')
    await engine().signIn({ email, password: PASSWORD })
    expect((await rotateRefreshToken(pg.db, customAuthSchema, replayed, ['race-secret'])).kind).toBe('invalid')
    expect(await activeSessions(userId)).toHaveLength(1)
  })

  it('rechecks the active session after waiting for another revocation', async () => {
    const { userId, replayed } = await replayable()
    const before = await versionOf(userId)
    const revocation = await holder()
    await revocation.query('update auth_users set session_version = session_version + 1 where id = $1', [userId])
    await revocation.query("update user_sessions set status = 'revoked' where user_id = $1", [userId])
    const replay = rotateRefreshToken(pg.db, customAuthSchema, replayed, ['race-secret'])
    await someoneWaitsOn(revocation.pid)
    await revocation.commit()
    await expect(replay).resolves.toEqual({ kind: 'invalid' })
    expect(await versionOf(userId)).toBe(before + 1)
  })

  it('revokes the active session even if it rotates while revocation waits', async () => {
    const { userId, replayed, current } = await replayable()
    const accountLock = await holder()
    await accountLock.query('select id from auth_users where id = $1 for no key update', [userId])
    const replay = rotateRefreshToken(pg.db, customAuthSchema, replayed, ['race-secret'])
    await someoneWaitsOn(accountLock.pid)
    await expect(rotateRefreshToken(pg.db, customAuthSchema, current, ['race-secret']))
      .resolves.toMatchObject({ kind: 'rotated' })
    await accountLock.commit()
    await expect(replay).resolves.toMatchObject({ kind: 'reuse_detected', userId })
    expect(await activeSessions(userId)).toEqual([])
  })

  it('revokes inside a caller transaction at read committed', async () => {
    const { userId, replayed } = await replayable()
    await expect(pg.db.transaction(
      (tx) => rotateRefreshToken(tx, customAuthSchema, replayed, ['race-secret']),
      { isolationLevel: 'read committed' },
    )).resolves.toMatchObject({ kind: 'reuse_detected', userId })
    expect(await activeSessions(userId)).toEqual([])
  })

  it.each(['repeatable read', 'serializable'] as const)('rejects replay revocation inside a caller transaction at %s', async (isolationLevel) => {
    const { userId, replayed } = await replayable()
    const before = await versionOf(userId)
    await expect(pg.db.transaction(
      (tx) => rotateRefreshToken(tx, customAuthSchema, replayed, ['race-secret']),
      { isolationLevel },
    )).rejects.toMatchObject({ code: 'AUTH_REFRESH_TRANSACTION_ISOLATION' })
    expect(await versionOf(userId)).toBe(before)
    expect(await activeSessions(userId)).toHaveLength(1)
  })

  /** Runs `work` while a trigger refuses `what` (the sweep: a session's revocation; the bump: a session version change). */
  async function refusing(what: 'sweep' | 'bump', work: () => Promise<unknown>) {
    await pg.pool.query("create or replace function refuse_write() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$")
    await pg.pool.query(what === 'sweep'
      ? "create trigger refuse_write before update on user_sessions for each row when (new.status = 'revoked') execute function refuse_write()"
      : 'create trigger refuse_write before update on auth_users for each row when (new.session_version <> old.session_version) execute function refuse_write()')
    try { await work() } finally { await pg.pool.query(`drop trigger refuse_write on ${what === 'sweep' ? 'user_sessions' : 'auth_users'}`) }
  }
  it('revokes and bumps in one transaction: a refused revocation leaves the version as it was', async () => {
    const { userId, replayed } = await replayable()
    const before = await versionOf(userId)
    await refusing('sweep', () => expect(rotateRefreshToken(pg.db, customAuthSchema, replayed, ['race-secret'])).rejects.toThrow())
    expect(await versionOf(userId)).toBe(before)
  })

  it('revokes and bumps in one transaction: a refused bump leaves the sessions active', async () => {
    const { userId, replayed } = await replayable()
    await refusing('bump', () => expect(rotateRefreshToken(pg.db, customAuthSchema, replayed, ['race-secret'])).rejects.toThrow())
    expect(await activeSessions(userId)).toHaveLength(1)
  })
})

describe('two administrators who remove each other', () => {
  it.each([
    ['disableUser', (userId: string) => engine().disableUser(userId, { keepOne: 'boss' })],
    ['setUserRoles', (userId: string) => engine().setUserRoles(userId, [], { keepOne: 'boss' })],
  ])('leave one of them, with %s at the same moment', async (_name, remove) => {
    for (let round = 0; round < 10; round++) {
      const bosses = [await user(), await user()]
      for (const { userId } of bosses) await engine().setUserRoles(userId, ['boss'])
      const results = await Promise.allSettled(bosses.map(({ userId }) => remove(userId)))
      expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected'])
      expect(results.find(({ status }) => status === 'rejected')).toMatchObject({ reason: { code: 'AUTH_LAST_OF_ROLE' } })
      const { items } = await engine().listUsers({ role: 'boss', status: 'active' })
      expect(items).toHaveLength(1)
      await engine().disableUser(items[0]!.userId)
    }
  })
})
