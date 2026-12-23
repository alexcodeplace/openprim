import { createD1Client } from '@openprim/db/sqlite/d1'
import { startD1 } from '@tooling/vitest-config/d1'
import { describe, expect, it, vi } from 'vitest'
import { eq, sql } from 'drizzle-orm'
import {
  ApiKeyExpiredError,
  ApiKeyLastUsedAtUpdateError,
  ApiKeyOwnerMismatchError,
  ApiKeyRevokedError,
  apiKeys,
  apiKeysSchema,
  issueApiKey,
  pushSchema,
  revokeApiKey,
  revokeApiKeysForOwner,
  verifyApiKey,
} from './index.js'
import { createTestDb, getApiKeyRecord } from './test-fixture.js'

describe('auth/api-keys', () => {
  it('issues a prefix.secret key, stores only the hashed secret, and verifies owner + scopes', async () => {
    const db = await createTestDb()
    const issued = await issueApiKey(db, {
      owner: 'site_123',
      issuedBy: { owner: 'site_123' },
      scopes: ['plugin.read', 'plugin.write'],
    })

    expect(issued.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    )

    const [prefix, secret] = issued.key.split('.')
    expect(prefix).toBeTruthy()
    expect(secret).toBeTruthy()

    const row = await getApiKeyRecord(db, issued.id)
    expect(row).toBeDefined()
    expect(row?.prefix).toBe(prefix)
    expect(row?.secretHash).not.toBe(secret)
    expect(row?.revokedAt).toBeNull()
    expect(row?.expiresAt).toBeNull()

    await expect(verifyApiKey(db, issued.key)).resolves.toEqual({
      id: issued.id,
      owner: 'site_123',
      scopes: ['plugin.read', 'plugin.write'],
    })
  })

  it('returns null for a wrong secret', async () => {
    const db = await createTestDb()
    const issued = await issueApiKey(db, {
      owner: 'site_123',
      issuedBy: { owner: 'site_123' },
      scopes: ['plugin.read'],
    })
    const [prefix] = issued.key.split('.')

    await expect(verifyApiKey(db, `${prefix}.wrong-secret`)).resolves.toBeNull()
  })

  it('returns null for an unknown prefix', async () => {
    const db = await createTestDb()
    const issued = await issueApiKey(db, {
      owner: 'site_123',
      issuedBy: { owner: 'site_123' },
      scopes: ['plugin.read'],
    })
    const [, secret] = issued.key.split('.')

    await expect(verifyApiKey(db, `unknown-prefix.${secret}`)).resolves.toBeNull()
  })

  it('preserves scopes exactly as issued', async () => {
    const db = await createTestDb()
    const scopes = ['plugin.read', 'reports.export', 'reports.export']
    const issued = await issueApiKey(db, {
      owner: 'site_456',
      issuedBy: { owner: 'site_456' },
      scopes,
    })

    await expect(verifyApiKey(db, issued.key)).resolves.toEqual({
      id: issued.id,
      owner: 'site_456',
      scopes,
    })
  })

  it('rejects issuing a key for an owner different from the authenticated issuer', async () => {
    const db = await createTestDb()

    await expect(
      issueApiKey(db, {
        owner: 'site_456',
        issuedBy: { owner: 'site_123' },
        scopes: ['plugin.read'],
      }),
    ).rejects.toBeInstanceOf(ApiKeyOwnerMismatchError)
  })

  it('rejects revoked keys with a typed error', async () => {
    const db = await createTestDb()
    const issued = await issueApiKey(db, {
      owner: 'site_123',
      issuedBy: { owner: 'site_123' },
      scopes: ['plugin.read'],
    })

    await db.update(apiKeys).set({ revokedAt: new Date() }).where(eq(apiKeys.id, issued.id))

    await expect(verifyApiKey(db, issued.key)).rejects.toBeInstanceOf(ApiKeyRevokedError)
  })

  it('ends one key or every key of an owner, and never those of somebody else', async () => {
    const db = await createTestDb()
    const issue = (owner: string) => issueApiKey(db, { owner, issuedBy: { owner }, scopes: ['plugin.read'] })
    const [first, second, third, other] = [await issue('a'), await issue('a'), await issue('a'), await issue('b')]

    expect(await revokeApiKey(db, { id: first.id, owner: 'b' })).toBe(false)
    expect(await revokeApiKey(db, { id: first.id, owner: 'a' })).toBe(true)
    expect(await revokeApiKey(db, { id: first.id, owner: 'a' })).toBe(false)
    await expect(verifyApiKey(db, first.key)).rejects.toBeInstanceOf(ApiKeyRevokedError)
    await expect(verifyApiKey(db, second.key)).resolves.not.toBeNull()

    expect(await revokeApiKeysForOwner(db, 'a')).toBe(2)
    await expect(verifyApiKey(db, third.key)).rejects.toBeInstanceOf(ApiKeyRevokedError)
    await expect(verifyApiKey(db, other.key)).resolves.not.toBeNull()
  })

  it('refuses the key of an owner who is not active', async () => {
    const db = await createTestDb()
    const issued = await issueApiKey(db, { owner: 'a', issuedBy: { owner: 'a' }, scopes: ['plugin.read'] })
    await expect(verifyApiKey(db, issued.key, { isOwnerActive: (owner) => owner === 'a' })).resolves.not.toBeNull()
    await expect(verifyApiKey(db, issued.key, { isOwnerActive: async () => false })).resolves.toBeNull()
    await expect(verifyApiKey(db, issued.key, { isOwnerActive: () => { throw new Error('directory down') } })).rejects.toThrow('directory down')
  })

  it('counts an expiry date that cannot be read as expired', async () => {
    const db = await createTestDb()
    const issued = await issueApiKey(db, { owner: 'a', issuedBy: { owner: 'a' }, scopes: ['plugin.read'] })
    await db.update(apiKeys).set({ expiresAt: sql`'-infinity'::timestamptz` }).where(eq(apiKeys.id, issued.id))
    await expect(verifyApiKey(db, issued.key)).rejects.toBeInstanceOf(ApiKeyExpiredError)
  })

  it('rejects expired keys with a typed error', async () => {
    const db = await createTestDb()
    const issued = await issueApiKey(db, {
      owner: 'site_123',
      issuedBy: { owner: 'site_123' },
      scopes: ['plugin.read'],
      expiresAt: new Date('2026-01-01T00:00:00.000Z'),
    })

    await expect(
      verifyApiKey(db, issued.key, { now: new Date('2026-01-02T00:00:00.000Z') }),
    ).rejects.toBeInstanceOf(ApiKeyExpiredError)
  })

  it('reports last-used update failures without failing authentication', async () => {
    const db = await createTestDb()
    const issued = await issueApiKey(db, {
      owner: 'site_123',
      issuedBy: { owner: 'site_123' },
      scopes: ['plugin.read'],
    })
    const onLastUsedAtUpdateError = vi.fn()
    const failingDb = new Proxy(db, {
      get(target, property, receiver) {
        if (property === 'update') {
          return () => {
            throw new Error('db unavailable')
          }
        }
        return Reflect.get(target, property, receiver)
      },
    }) as typeof db

    await expect(
      verifyApiKey(failingDb, issued.key, { onLastUsedAtUpdateError }),
    ).resolves.toEqual({
      id: issued.id,
      owner: 'site_123',
      scopes: ['plugin.read'],
    })
    expect(onLastUsedAtUpdateError).toHaveBeenCalledWith(expect.any(ApiKeyLastUsedAtUpdateError))
  })
})

describe('auth/api-keys on D1', () => {
  it('issues, verifies, expires and revokes keys', async () => {
    const { binding, stop } = await startD1()
    try {
      const db = createD1Client(binding, { schema: apiKeysSchema })
      await pushSchema(db)
      await pushSchema(db) // can run again
      const issue = (owner: string, expiresAt?: Date) => issueApiKey(db, { owner, issuedBy: { owner }, scopes: ['read'], expiresAt })
      const [first, second, other] = [await issue('ann'), await issue('ann'), await issue('bob')]
      expect(await verifyApiKey(db, first.key)).toEqual({ id: first.id, owner: 'ann', scopes: ['read'] })
      expect(await verifyApiKey(db, `${first.key}x`)).toBeNull()
      const old = await issue('ann', new Date(Date.now() - 1000))
      await expect(verifyApiKey(db, old.key)).rejects.toBeInstanceOf(ApiKeyExpiredError)
      expect(await revokeApiKey(db, { id: first.id, owner: 'bob' })).toBe(false)
      expect(await revokeApiKey(db, { id: first.id, owner: 'ann' })).toBe(true)
      expect(await revokeApiKeysForOwner(db, 'ann')).toBe(2)
      await expect(verifyApiKey(db, second.key)).rejects.toBeInstanceOf(ApiKeyRevokedError)
      expect(await verifyApiKey(db, other.key)).toMatchObject({ owner: 'bob' })
    } finally {
      await stop()
    }
  }, 60_000)
})
