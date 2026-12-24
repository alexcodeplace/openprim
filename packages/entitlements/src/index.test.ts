import { describe, expect, it } from 'vitest'
import { createEntitlements, EntitlementExpiryError, isEntitlementExpiryError, isEntitlementError } from './index.js'
import { createTestDb, getGrant, listGrants, seedGrant, seedTierGrant, setTestNow } from './test-fixture.js'

describe('@openprim/entitlements', () => {
  it('can returns true for a live grant', async () => {
    const db = await createTestDb()
    const entitlements = createEntitlements({ db })
    setTestNow(db, new Date('2026-07-04T00:00:00.000Z'))
    await seedGrant(db, {
      account: 'acct_live',
      feature: 'feature:reports',
      tier: 'pro',
      expiresAt: new Date('2026-07-05T00:00:00.000Z'),
    })

    await expect(entitlements.can('acct_live', 'feature:reports')).resolves.toBe(true)
  })

  it('can returns false when a grant is missing', async () => {
    const db = await createTestDb()
    const entitlements = createEntitlements({ db })
    setTestNow(db, new Date('2026-07-04T00:00:00.000Z'))

    await expect(entitlements.can('acct_missing', 'feature:reports')).resolves.toBe(false)
  })

  it('can returns false when a grant is expired', async () => {
    const db = await createTestDb()
    const entitlements = createEntitlements({ db })
    setTestNow(db, new Date('2026-07-04T00:00:00.000Z'))
    await seedGrant(db, {
      account: 'acct_expired',
      feature: 'feature:reports',
      tier: 'pro',
      expiresAt: new Date('2026-07-03T23:59:59.999Z'),
    })

    await expect(entitlements.can('acct_expired', 'feature:reports')).resolves.toBe(false)
  })

  it('treats expiresAt equal to now as expired', async () => {
    const db = await createTestDb()
    const entitlements = createEntitlements({ db })
    const now = new Date('2026-07-04T00:00:00.000Z')
    setTestNow(db, now)
    await seedGrant(db, {
      account: 'acct_boundary',
      feature: 'feature:reports',
      tier: 'pro',
      expiresAt: now,
    })

    await expect(entitlements.can('acct_boundary', 'feature:reports')).resolves.toBe(false)
  })

  it('quota returns the stored tier quota for an active entitlement', async () => {
    const db = await createTestDb()
    const entitlements = createEntitlements({ db })
    setTestNow(db, new Date('2026-07-04T00:00:00.000Z'))
    await seedTierGrant(db, {
      capability: 'plugin:translate',
      tier: 'pro',
      quotaKey: 'translate:chars',
      quotaValue: 10,
    })
    await seedGrant(db, {
      account: 'acct_quota',
      feature: 'plugin:translate',
      tier: 'pro',
    })

    await expect(entitlements.quota('acct_quota', 'translate:chars')).resolves.toBe(10)
  })

  it('quota returns 0 when the subject has no active entitlement for the plugin capability', async () => {
    const db = await createTestDb()
    const entitlements = createEntitlements({ db })
    await seedTierGrant(db, {
      capability: 'plugin:translate',
      tier: 'pro',
      quotaKey: 'translate:chars',
      quotaValue: 10,
    })

    await expect(entitlements.quota('acct_missing', 'translate:chars')).resolves.toBe(0)
  })

  it('setTier is idempotent for the same capability+tier', async () => {
    const db = await createTestDb()
    const entitlements = createEntitlements({ db })
    const now = new Date('2026-07-04T12:00:00.000Z')
    setTestNow(db, now)
    await seedTierGrant(db, { capability: 'plugin:translate', tier: 'pro' })

    await entitlements.setTier('acct_tier', { capability: 'plugin:translate', tier: 'pro' })
    const firstRows = await listGrants(db, 'acct_tier')

    await entitlements.setTier('acct_tier', { capability: 'plugin:translate', tier: 'pro' })
    const secondRows = await listGrants(db, 'acct_tier')

    expect(secondRows).toEqual(firstRows)
  })

  it('setTier works with a client that has no transactions', async () => {
    const db = await createTestDb()
    await seedTierGrant(db, { capability: 'plugin:seats', tier: 'pro' })
    const without = Object.create(db, { transaction: { value: undefined } }) as typeof db
    const service = createEntitlements({ db: without })
    await service.setTier('account-1', { capability: 'plugin:seats', tier: 'pro' })
    expect(await service.can('account-1', 'plugin:seats')).toBe(true)
  })

  it('setTier upserts the entitlement row for the referenced capability', async () => {
    const db = await createTestDb()
    const entitlements = createEntitlements({ db })
    setTestNow(db, new Date('2026-07-04T12:00:00.000Z'))
    await seedTierGrant(db, { capability: 'plugin:translate', tier: 'enterprise' })
    await seedTierGrant(db, {
      capability: 'plugin:translate',
      tier: 'enterprise',
      quotaKey: 'translate:chars',
      quotaValue: 100,
    })

    await entitlements.setTier(
      { account: 'acct_apply', tenantId: 'tenant_1' },
      { capability: 'plugin:translate', tier: 'enterprise' },
    )

    await expect(entitlements.can('acct_apply', 'plugin:translate')).resolves.toBe(true)
    await expect(entitlements.quota('acct_apply', 'translate:chars')).resolves.toBe(100)

    const grant = await getGrant(db, 'acct_apply', 'plugin:translate')
    expect(grant?.tier).toBe('enterprise')
  })
})


describe('finite entitlement lifecycle', () => {
  it('identifies expiry errors structurally across package copies', () => {
    expect(isEntitlementExpiryError(new EntitlementExpiryError())).toBe(true)
    expect(isEntitlementError({ name: 'EntitlementExpiryError', code: 'ENTITLEMENT_EXPIRY' })).toBe(true)
    expect(isEntitlementExpiryError(null)).toBe(false)
  })
  it('grants a finite tier, expires at the exact deadline, and renews without another row', async () => {
    const db = await createTestDb(), service = createEntitlements({ db })
    await seedTierGrant(db, { capability: 'plugin:storage', tier: 'paid', quotaKey: 'storage:gb', quotaValue: 10 })
    const deadline = new Date('2026-10-01T00:00:00Z')
    setTestNow(db, new Date('2026-09-01T00:00:00Z'))
    await service.setTier('acct', { capability: 'plugin:storage', tier: 'paid' }, { expiresAt: deadline })
    expect(await service.quota('acct', 'storage:gb')).toBe(10)
    setTestNow(db, deadline)
    expect(await service.can('acct', 'plugin:storage')).toBe(false)
    expect(await service.quota('acct', 'storage:gb')).toBe(0)
    await service.setTier('acct', { capability: 'plugin:storage', tier: 'paid' }, { expiresAt: new Date('2026-11-01T00:00:00Z') })
    expect(await service.can('acct', 'plugin:storage')).toBe(true)
    expect(await listGrants(db, 'acct')).toHaveLength(1)
  })
  it('revokes only the selected account/capability and replay does not move expiry', async () => {
    const db = await createTestDb(), service = createEntitlements({ db })
    const now = new Date('2026-09-09T00:00:00Z')
    setTestNow(db, now)
    for (const account of ['one', 'two']) await seedGrant(db, { account, feature: 'feature:reports', tier: 'pro' })
    await seedGrant(db, { account: 'one', feature: 'feature:other', tier: 'pro' })
    await service.revoke('one', 'feature:reports')
    expect(await service.can('one', 'feature:reports')).toBe(false)
    setTestNow(db, new Date(now.getTime() + 1000))
    await service.revoke('one', 'feature:reports')
    expect((await getGrant(db, 'one', 'feature:reports'))?.expiresAt).toEqual(now)
    expect(await service.can('two', 'feature:reports')).toBe(true)
    expect(await service.can('one', 'feature:other')).toBe(true)
    await service.revoke('missing', 'feature:reports')
    expect(await listGrants(db, 'missing')).toHaveLength(0)
  })
  it('rejects invalid expiry before mutating an existing grant', async () => {
    const db = await createTestDb(), service = createEntitlements({ db })
    await seedTierGrant(db, { capability: 'plugin:storage', tier: 'paid' })
    await service.setTier('acct', { capability: 'plugin:storage', tier: 'paid' })
    await expect(service.setTier('acct', { capability: 'plugin:storage', tier: 'paid' }, { expiresAt: new Date(NaN) })).rejects.toMatchObject({ code: 'ENTITLEMENT_EXPIRY' })
    expect((await getGrant(db, 'acct', 'plugin:storage'))?.expiresAt).toBeNull()
  })
})
