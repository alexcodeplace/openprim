import { describe, expect, it } from 'vitest'
import { sql } from 'drizzle-orm'
import { createPgliteClient } from '@openprim/db/postgres/pglite'
import { createEntitlements, pushSchema } from './index.js'
import { entitlementsSchema, entitlementTierGrants } from './schema.js'

async function fixture() {
  const db = createPgliteClient({ schema: entitlementsSchema })
  await pushSchema(db)
  await db.execute(sql`CREATE TABLE host_source (account text PRIMARY KEY, active boolean NOT NULL)`)
  await db.insert(entitlementTierGrants).values({
    capability: 'plugin:example', tier: 'free', quotaKey: 'example:projects', quotaValue: 1,
  })
  return db
}

describe('authentic transaction projection', () => {
  it('commits the host source and entitlement inside the same transaction', async () => {
    const db = await fixture()
    try {
      await db.transaction(async tx => {
        await tx.execute(sql`INSERT INTO host_source VALUES ('account', true)`)
        const service = createEntitlements({ db: tx })
        await service.setTier('account', { capability: 'plugin:example', tier: 'free' })
        expect(await service.quota('account', 'example:projects')).toBe(1)
      })
      expect(await createEntitlements({ db }).can('account', 'plugin:example')).toBe(true)
    } finally { await db.$client.close() }
  })

  it('outer rollback removes both host source and nested projection', async () => {
    const db = await fixture()
    try {
      await expect(db.transaction(async tx => {
        await tx.execute(sql`INSERT INTO host_source VALUES ('account', true)`)
        await createEntitlements({ db: tx }).setTier('account', { capability: 'plugin:example', tier: 'free' })
        throw new Error('host mutation failed')
      })).rejects.toThrow('host mutation failed')
      expect(await createEntitlements({ db }).can('account', 'plugin:example')).toBe(false)
      expect((await db.$client.query('SELECT * FROM host_source')).rows).toEqual([])
    } finally { await db.$client.close() }
  })

  it('does not permit a service to extend a transaction lifetime', async () => {
    const db = await fixture()
    try {
      const service = await db.transaction(async tx => createEntitlements({ db: tx }))
      await expect(service.can('account', 'plugin:example')).rejects.toMatchObject({ code: 'transaction-capability' })
    } finally { await db.$client.close() }
  })
})
