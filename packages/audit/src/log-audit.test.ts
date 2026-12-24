import { expect, it } from 'vitest'
import type { Querier } from '@openprim/db'
import { isD1Client } from '@openprim/db/locking'
import type { TransactionalDatabase } from '@openprim/db'
import type { D1Client, PortableQuerier } from '@openprim/db/d1'
import { sql } from 'drizzle-orm'
import { auditStatement, logAudit, recordAudit } from './log-audit.js'
import { auditLog, type AuditSchema } from './schema.js'
import { countAudit, getAuditById, onBothDatabases } from './test-fixture.js'

onBothDatabases('logAudit', (createTestDb) => {
  it('inserts a row and returns logged:true with id', async () => {
    const db = await createTestDb()

    const result = await logAudit(db, {
      actorId: 'user-1',
      actorType: 'user',
      actorLabel: 'Alice',
      action: 'update',
      entityType: 'deal',
      entityId: 'deal-1',
      tenantId: 'tenant-a',
      metadata: { field: 'status' },
      ip: '127.0.0.1',
    })

    expect(result.logged).toBe(true)
    expect(result.id).toBeTypeOf('string')
    expect(await countAudit(db)).toBe(1)

    const row = await getAuditById(db, result.id!)
    expect(row?.action).toBe('update')
    expect(row?.entityId).toBe('deal-1')
  })

  it('saves an entry together with the change, or neither of them', async () => {
    const db = await createTestDb()
    const event = { action: 'post.publish', entityType: 'post', entityId: 'post-7', tenantId: 'acme', metadata: { by: 'hand' } }
    /** The change is an entry of its own here. The second one breaks the transaction. */
    const change = (entityId: string) => ({ ...event, action: 'change', entityId })
    if (isD1Client(db as PortableQuerier<AuditSchema>)) {
      const d1 = db as unknown as D1Client<AuditSchema>
      const save = (...more: ReturnType<typeof d1.prepare>[]) => d1.batch([d1.prepare(auditStatement(d1, change('a'))), d1.prepare(auditStatement(d1, event)), ...more])
      await expect(save(d1.prepare(sql`INSERT INTO nowhere VALUES (1)`))).rejects.toThrow()
      expect(await countAudit(db)).toBe(0)
      await save()
    } else {
      const save = (breaks: boolean) => (db as TransactionalDatabase<AuditSchema>).transaction(async (tx) => {
        await tx.execute(auditStatement(tx, change('a')))
        expect((await getAuditById(tx, await recordAudit(tx, event)))?.metadata).toEqual({ by: 'hand' })
        if (breaks) throw new Error('something else went wrong')
      })
      await expect(save(true)).rejects.toThrow('something else went wrong')
      expect(await countAudit(db)).toBe(0)
      await save(false)
    }
    expect((await db.select({ action: auditLog.action, metadata: auditLog.metadata }).from(auditLog)).sort((a, b) => a.action.localeCompare(b.action)))
      .toEqual([{ action: 'change', metadata: { by: 'hand' } }, { action: 'post.publish', metadata: { by: 'hand' } }])
  })

  it('gives a query that does not run by itself, also when somebody awaits it', async () => {
    const db = await createTestDb()
    await auditStatement(db, { action: 'post.publish', entityType: 'post', entityId: 'post-7' })
    expect(await countAudit(db)).toBe(0)
  })

  it('undoes the transaction when the entry can not be saved', async () => {
    const db = await createTestDb()
    await expect(recordAudit(db, { action: null as never, entityType: 'post', entityId: 'post-7' })).rejects.toThrow()
    expect(await countAudit(db)).toBe(0)
  })

  it('never throws when the insert rejects', async () => {
    const failingDb = {
      insert: () => ({
        values: () => ({
          returning: () => Promise.reject(new Error('db down')),
        }),
      }),
    } as unknown as Querier<AuditSchema>

    await expect(
      logAudit(failingDb, {
        action: 'delete',
        entityType: 'deal',
        entityId: 'deal-2',
      }),
    ).resolves.toEqual({
      logged: false,
      error: expect.any(Error),
    })
  })

  it('accepts nullable actorId and roundtrips metadata jsonb', async () => {
    const db = await createTestDb()

    const result = await logAudit(db, {
      actorId: null,
      actorType: 'system',
      action: 'cron.run',
      entityType: 'job',
      entityId: 'job-1',
      metadata: { nested: { ok: true }, count: 3 },
    })

    expect(result.logged).toBe(true)
    const row = await getAuditById(db, result.id!)
    expect(row?.actorId).toBeNull()
    expect(row?.metadata).toEqual({ nested: { ok: true }, count: 3 })
  })
})
