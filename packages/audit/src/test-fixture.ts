import { PGlite } from '@electric-sql/pglite'
import { startD1 } from '@tooling/vitest-config/d1'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import { afterAll, beforeAll, describe } from 'vitest'
import type { Querier } from '@openprim/db'
import { createD1Client, type PortableQuerier } from '@openprim/db/sqlite/d1'
import { pushSchema } from './migrate.js'
import { auditLog, auditSchema } from './schema.js'
import type { AuditEvent } from './types.js'

export type TestSchema = typeof auditSchema

export type TestDb = Querier<TestSchema>
interface Opened { db: TestDb; stop(): Promise<void> }

async function open(db: PortableQuerier<TestSchema>, stop: () => Promise<void>): Promise<Opened> {
  await pushSchema(db)
  await pushSchema(db) // can run again
  return { db: db as TestDb, stop }
}

async function postgres(): Promise<Opened> {
  const client = new PGlite()
  return open(drizzle(client, { schema: auditSchema }) as unknown as TestDb, () => client.close())
}

async function d1(): Promise<Opened> {
  const { binding, stop } = await startD1()
  return open(createD1Client(binding, { schema: auditSchema }), stop)
}

/** Runs the tests on both databases. `createTestDb` gives them an empty table. */
export function onBothDatabases(name: string, tests: (createTestDb: () => Promise<TestDb>) => void): void {
  describe.each([['PostgreSQL', postgres], ['D1', d1]] as const)(`${name} on %s`, (_name, start) => {
    let opened: Opened
    beforeAll(async () => { opened = await start() }, 60_000)
    afterAll(() => opened.stop())
    tests(async () => {
      await opened.db.delete(auditLog)
      return opened.db
    })
  })
}

export async function seedAudit(
  db: TestDb,
  event: AuditEvent & { createdAt?: Date },
): Promise<string> {
  const [row] = await db
    .insert(auditLog)
    .values({
      actorId: event.actorId ?? null,
      actorType: event.actorType ?? null,
      actorLabel: event.actorLabel ?? null,
      action: event.action,
      entityType: event.entityType,
      entityId: event.entityId,
      metadata: event.metadata ?? null,
      ip: event.ip ?? null,
      tenantId: event.tenantId ?? null,
      ...(event.createdAt ? { createdAt: event.createdAt } : {}),
    })
    .returning({ id: auditLog.id })

  return row!.id
}

export async function countAudit(db: TestDb): Promise<number> {
  const rows = await db.select({ id: auditLog.id }).from(auditLog)
  return rows.length
}

export async function getAuditById(
  db: TestDb,
  id: string,
): Promise<typeof auditLog.$inferSelect | undefined> {
  const [row] = await db.select().from(auditLog).where(eq(auditLog.id, id)).limit(1)
  return row
}
