import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { eq, sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { withTransactionIdentity, isTransactionCapabilityError } from '@openprim/db'
import { createCustomAuth, customAuthSchema, authUsers, authUsersCreationSql, userSessionsCreationSql,
  serviceTokensCreationSql } from '@openprim/auth/engine-custom'
import { isUserActivationError } from '@openprim/auth'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'

const schema = customAuthSchema
const harness = await startNativeProofDatabase(schema, async db => {
  for (const statement of [authUsersCreationSql(), userSessionsCreationSql(), serviceTokensCreationSql()]) await db.execute(sql.raw(statement))
})
const { db, pool } = harness
const origin = 'https://app.example.com'
const settings = { schema, origin, roles: { editor: [] }, jwtSecrets: [crypto.randomUUID()], pepper: { currentVersion: 'fixture', secrets: { fixture: crypto.randomUUID() } } }
const engine = database => createCustomAuth({ ...settings, db: database })
const account = { email: 'native-user-enable@example.com', password: 'existing-native-activation-password' }
try {
  const api = engine(db), { userId } = await api.createUser({ ...account, roles: ['editor'] })
  /** Signs in and keeps the cookies, as a browser does. */
  const signIn = async () => {
    const answer = new Headers()
    const user = await api.signIn({ method: 'POST', headers: new Headers({ origin }) }, account, answer)
    return { user, request: { method: 'GET', headers: new Headers({ cookie: answer.getSetCookie().map(cookie => cookie.split(';')[0]).join('; ') }) } }
  }
  const before = await signIn()
  const issued = await api.keys.issue({ userId, label: 'original-personal-credential' })
  await api.disableUser(userId)
  const [disabled] = await db.select().from(authUsers).where(eq(authUsers.id, userId))
  const dormant = await api.keys.issue({ userId, label: 'issued-while-disabled' })
  assert.equal(await api.keys.verify(dormant.key), null)
  const connections = [], operations = []
  let blocker, locked = false
  try {
    blocker = await pool.connect(); connections.push(blocker)
    await blocker.query('BEGIN'); locked = true
    await blocker.query('SELECT id FROM auth_users WHERE id=$1 FOR UPDATE', [userId])
    const blockerPid = (await blocker.query('SELECT pg_backend_pid() AS id')).rows[0].id
    const pids = []
    for (let index = 0; index < 2; index++) {
      const connection = await pool.connect(); connections.push(connection)
      pids.push((await connection.query('SELECT pg_backend_pid() AS id')).rows[0].id)
      operations.push(engine(withTransactionIdentity(drizzle(connection, { schema }))).enableUser(userId)
        .then(() => ({ ok: true }), error => ({ ok: false, error })))
    }
    assert.equal(new Set([blockerPid, ...pids]).size, 3)
    let blocked = false
    const deadline = performance.now() + 5000
    while (performance.now() < deadline) {
      const waits = await pool.query(`WITH RECURSIVE waits(root,pid) AS (
        SELECT unnest($1::int[]),unnest($1::int[]) UNION SELECT root,unnest(pg_blocking_pids(pid)) FROM waits
      ) SELECT count(DISTINCT root)::integer AS n FROM waits WHERE pid=$2`, [pids, blockerPid])
      if (waits.rows[0].n === 2) { blocked = true; break }
      await delay(10)
    }
    assert.equal(blocked, true, 'Both real enables must wait on the original user row')
    await blocker.query('COMMIT'); locked = false
    const results = await Promise.all(operations)
    assert.ok(results.every(value => value.ok), results.find(value => !value.ok)?.error)
  } finally {
    if (locked) await blocker.query('ROLLBACK')
    await Promise.allSettled(operations)
    for (const connection of connections) connection.release()
  }
  const [enabled] = await db.select().from(authUsers).where(eq(authUsers.id, userId))
  assert.deepEqual(enabled, { ...disabled, status: 'active', sessionVersion: disabled.sessionVersion + 1 })
  assert.equal(await api.getSession(before.request, new Headers()), null)
  assert.equal(await api.keys.verify(issued.key), null)
  assert.equal(await api.keys.verify(dormant.key), null)
  const fresh = await signIn()
  assert.deepEqual(await api.getSession(fresh.request, new Headers()), fresh.user)
  await api.enableUser(userId)
  assert.deepEqual(await api.getSession(fresh.request, new Headers()), fresh.user)
  await api.disableUser(userId)
  const [beforeRollback] = await db.select().from(authUsers).where(eq(authUsers.id, userId))
  await assert.rejects(db.transaction(async tx => { await engine(tx).enableUser(userId); throw new Error('caller rollback') }), /caller rollback/)
  assert.deepEqual((await db.select().from(authUsers).where(eq(authUsers.id, userId)))[0], beforeRollback)
  const retained = await db.transaction(async tx => engine(tx))
  await assert.rejects(retained.enableUser(userId), isTransactionCapabilityError)
  await assert.rejects(api.enableUser('missing-generic-text-id'), error => isUserActivationError(error) && error.code === 'AUTH_ACTIVATION_NOT_FOUND')
  console.log('SMOKE PASS: native public user reactivation, two observed PostgreSQL waiters with one version transition, old session/PAT refusal, fresh native login, active no-op and caller transaction rollback/lifetime')
} finally { await harness.stop() }
