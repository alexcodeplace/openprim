import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { sql } from 'drizzle-orm'
import { FraudContextError, isFraudContextError } from './errors.js'
import { ipClusterAdapter } from './adapters/ip-cluster.js'
import { registerAdapter, resetAdaptersForTest, runFraudPipeline } from './registry.js'
import { createUser, createReferral, createReferralLink } from '../test/fixtures.js'
import { closeTestDb, makeTestDb, type TestDb } from '../test/pglite-db.js'
import { createPgliteFraudHostStore } from '../test/host-store-fixture.js'
import { fraudParties } from './host-store.js'

let db: TestDb
beforeAll(async () => { db = await makeTestDb() })
afterAll(async () => { resetAdaptersForTest(); await closeTestDb() })

describe('fraud authentic transaction result and diagnostic privacy', () => {
  it('recognizes typed missing-evidence failures without relying on class identity', () => {
    const error = new FraudContextError('programConversion')
    expect(isFraudContextError(error)).toBe(true)
    expect(isFraudContextError({ name: error.name, code: error.code, field: error.field, message: error.message })).toBe(true)
    expect(isFraudContextError({ name: error.name, code: 'OTHER', field: '', message: '' })).toBe(false)
  })

  it('evaluates the actual native transaction row-array shape without erasing a legacy IP cluster', async () => {
    const owner = await createUser(db)
    const link = await createReferralLink(db, owner.id)
    let referralId = '', refereeUserId = ''
    for (let index = 0; index < 3; index++) {
      const user = await createUser(db)
      const referral = await createReferral(db, { referrerUserId: owner.id, refereeUserId: user.id, linkId: link.id })
      await db.execute(sql`UPDATE referrals SET ip_hash_referee='0123456789abcdef' WHERE id=${referral.id}::uuid`)
      referralId = referral.id
      refereeUserId = user.id
    }
    const result = await db.transaction(async tx => {
      const host = createPgliteFraudHostStore(tx)
      return ipClusterAdapter.evaluate({ db: tx, host, ...await fraudParties(host, { referrerUserId: owner.id, refereeUserId }),
        referralId, purchaseId: crypto.randomUUID(), platformNetAgorot: 1000 }, { enabled: true, params: { clusterSize: 3, windowHours: 4 } })
    })
    expect(result).toMatchObject({ action: 'flag', codes: ['IP_CLUSTER'], detail: { clusterSize: 3 } })
  })

  it('evaluates shared-transaction adapters serially while preserving maximum severity', async () => {
    resetAdaptersForTest()
    let active = 0, maximum = 0
    const order: string[] = []
    for (const [key, action] of [['fixture-flag', 'flag'], ['fixture-hold', 'hold']] as const) {
      registerAdapter({ key, points: ['EARN'], async evaluate() {
        active++
        maximum = Math.max(maximum, active)
        order.push(key)
        await Promise.resolve()
        active--
        return { adapter: key, action, codes: ['OBSERVED_SIGNAL'] }
      } })
    }
    try {
      const result = await db.transaction(tx => runFraudPipeline({ point: 'EARN', ctx: {}, db: tx,
        userId: crypto.randomUUID(), fraudConfig: {}, persistEvents: false }))
      expect(maximum).toBe(1)
      expect(order).toEqual(['fixture-flag', 'fixture-hold'])
      expect(result.action).toBe('hold')
      expect(result.signals).toHaveLength(2)
    } finally { resetAdaptersForTest() }
  })

  it('keeps EARN adapter exceptions fail-closed without logging private source details', async () => {
    resetAdaptersForTest()
    registerAdapter({ key: 'fixture-failure', points: ['EARN'], async evaluate() { throw new Error('private-source-account-receipt') } })
    const logger = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const result = await db.transaction(tx => runFraudPipeline({ point: 'EARN', ctx: {}, db: tx,
        userId: crypto.randomUUID(), fraudConfig: { 'fixture-failure': { enabled: true } }, persistEvents: false }))
      expect(result).toMatchObject({ action: 'hold', signals: [{ adapter: 'fixture-failure', action: 'hold', codes: ['adapter_error'] }] })
      expect(logger).toHaveBeenCalled()
      expect(logger.mock.calls.flat().map(value => String(value)).join(' ')).not.toContain('private-source-account-receipt')
    } finally { logger.mockRestore(); resetAdaptersForTest() }
  })
})
