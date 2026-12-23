import { PGlite } from '@electric-sql/pglite'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import type { TransactionalDatabase } from '@openprim/db'
import { withTransactionIdentity } from '@openprim/db'
import { pushSchema } from './migrate.js'
import { auditLog, auditSchema } from './schema.js'
import type { AuditEvent } from './types.js'

export type TestSchema = typeof auditSchema

export async function createTestDb(): Promise<TransactionalDatabase<TestSchema>> {
  const client = new PGlite()
  const db = withTransactionIdentity(drizzle(client, { schema: auditSchema })) as unknown as TransactionalDatabase<TestSchema>

  await pushSchema(db)

  return db
}

export async function seedAudit(
  db: TransactionalDatabase<TestSchema>,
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

export async function countAudit(db: TransactionalDatabase<TestSchema>): Promise<number> {
  const rows = await db.select({ id: auditLog.id }).from(auditLog)
  return rows.length
}

export async function getAuditById(
  db: TransactionalDatabase<TestSchema>,
  id: string,
): Promise<typeof auditLog.$inferSelect | undefined> {
  const [row] = await db.select().from(auditLog).where(eq(auditLog.id, id)).limit(1)
  return row
}
