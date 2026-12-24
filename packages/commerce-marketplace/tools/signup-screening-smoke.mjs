import assert from 'node:assert/strict'
import { eq, sql } from 'drizzle-orm'
import { bindReferralOnSignup, isReferralSettingsNotFoundError } from '@openprim/affiliate'
import { createProgramLink } from '@openprim/commerce-marketplace/programs'
import { getAdaptersForPoint, resetAdaptersForTest, resetFraudAdapterRegistrationForTest } from '@openprim/affiliate/fraud'
import { startNativeProofDatabase } from '../../../tools/native-financial-proof-db.mjs'
import { schema, prepare, users, addUser, fraudHost, rows } from './conversion-proof-source.mjs'

resetAdaptersForTest()
resetFraudAdapterRegistrationForTest()
const harness = await startNativeProofDatabase(schema, async db => {
  await prepare(db)
  await db.execute(sql`CREATE TABLE fraud_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES conversion_proof_user(id),
    referral_id uuid REFERENCES referrals(id), decision_point text NOT NULL, adapter text NOT NULL,
    action text NOT NULL, codes text[] NOT NULL DEFAULT '{}', detail jsonb, resolved_by uuid,
    resolved_at timestamptz, ts timestamptz NOT NULL DEFAULT now()
  )`)
  await db.execute(sql`CREATE UNIQUE INDEX fraud_events_open_noref_uq ON fraud_events(user_id,decision_point,adapter)
    WHERE referral_id IS NULL AND resolved_at IS NULL`)
  await db.execute(sql`CREATE UNIQUE INDEX fraud_events_open_uq ON fraud_events(user_id,referral_id,decision_point,adapter)
    WHERE referral_id IS NOT NULL AND resolved_at IS NULL`)
  await db.execute(sql`CREATE TABLE signup_proof_settings (id integer PRIMARY KEY, config jsonb NOT NULL)`)
  await db.execute(sql`INSERT INTO signup_proof_settings(id,config) VALUES (1,'{}')`)
})
const { db, pool } = harness
try {
  const owner = await addUser(db)
  const link = await db.transaction(tx => createProgramLink(tx, { userId: owner, capabilities: [] }, {
    operationId: 'native-signup-link', programKey: 'friends', kind: 'referral', targetPath: '/welcome',
  }))
  async function bind(userId, requireScreening, failIdentity = false, email = `${userId}@example.com`) {
    return db.transaction(async tx => {
      const [user] = await tx.select().from(users).where(eq(users.id, userId)).for('update')
      assert.ok(user)
      const source = fraudHost(tx)
      const host = { ...source,
        async getFraudConfig() {
          return rows(await tx.execute(sql`SELECT config FROM signup_proof_settings WHERE id=1`))[0]?.config ?? null
        },
        async findExistingUserIdByEmailCanonical(canonical) {
          if (failIdentity) throw new Error('private-native-signup-directory-token')
          return source.findExistingUserIdByEmailCanonical(canonical)
        },
      }
      return bindReferralOnSignup(tx, { refereeUserId: userId, refereeEmail: email,
        linkId: link.id, clickedAt: new Date(), host, requireScreening })
    })
  }

  const heldUser = await addUser(db)
  const held = await bind(heldUser, true, true)
  assert.ok(held?.quarantinedAt instanceof Date)
  const heldEvents = (await pool.query('SELECT action,codes,detail FROM fraud_events WHERE user_id=$1', [heldUser])).rows
  assert.deepEqual(heldEvents, [{ action: 'hold', codes: ['adapter_error'], detail: null }])
  assert.ok(!JSON.stringify(heldEvents).includes('private-native-signup-directory-token'))
  // Healthy source recovery must not silently clear an existing quarantine or create another binding.
  assert.deepEqual(await bind(heldUser, true), held)
  assert.equal((await pool.query('SELECT count(*)::integer AS n FROM referrals WHERE referee_user_id=$1', [heldUser])).rows[0].n, 1)

  const ordinaryUser = await addUser(db)
  assert.equal((await bind(ordinaryUser, false, true))?.quarantinedAt, null)
  const healthyUser = await addUser(db)
  assert.equal((await bind(healthyUser, true))?.quarantinedAt, null)

  await db.update(users).set({ emailIndex: 'duplicate@gmail.com' }).where(eq(users.id, owner))
  const duplicateUser = await addUser(db)
  assert.equal(await bind(duplicateUser, true, false, 'dup.licate+native@gmail.com'), null)
  assert.equal((await pool.query('SELECT count(*)::integer AS n FROM referrals WHERE referee_user_id=$1', [duplicateUser])).rows[0].n, 0)
  const blockedEvents = (await pool.query('SELECT action,codes FROM fraud_events WHERE user_id=$1', [duplicateUser])).rows
  assert.ok(blockedEvents.some(event => event.action === 'block' && event.codes.includes('CANONICAL_EMAIL_EXISTS')))

  const disabledConfig = Object.fromEntries(getAdaptersForPoint('SIGNUP').map(adapter => [adapter.key, { enabled: false }]))
  assert.ok(Object.keys(disabledConfig).length > 0)
  await db.execute(sql`UPDATE signup_proof_settings SET config=${JSON.stringify(disabledConfig)}::jsonb WHERE id=1`)
  const disabledUser = await addUser(db)
  assert.ok((await bind(disabledUser, true))?.quarantinedAt instanceof Date)

  await db.execute(sql`DELETE FROM signup_proof_settings`)
  const noSettingsUser = await addUser(db)
  await assert.rejects(bind(noSettingsUser, true), isReferralSettingsNotFoundError)
  assert.equal((await pool.query('SELECT count(*)::integer AS n FROM referrals WHERE referee_user_id=$1', [noSettingsUser])).rows[0].n, 0)
  console.log('SMOKE PASS: affiliate required SIGNUP public entrypoints, actual PostgreSQL identity checks, held reader failure, safe events, preserved quarantine replay, legacy tolerance and missing-config refusal')
} finally { resetAdaptersForTest(); resetFraudAdapterRegistrationForTest(); await harness.stop() }
