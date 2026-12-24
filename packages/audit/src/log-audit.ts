import type { Querier } from '@openprim/db'
import type { PortableQuerier } from '@openprim/db/d1'
import type { SQLWrapper } from 'drizzle-orm'
import { auditLog } from './schema.js'
import type { AuditSchema } from './schema.js'
import type { AuditEvent, LogAuditResult } from './types.js'

const rowOf = (event: AuditEvent) => ({
  actorId: event.actorId ?? null,
  actorType: event.actorType ?? null,
  actorLabel: event.actorLabel ?? null,
  action: event.action,
  entityType: event.entityType,
  entityId: event.entityId,
  metadata: event.metadata ?? null,
  ip: event.ip ?? null,
  tenantId: event.tenantId ?? null,
})

/**
 * Saves an entry in your transaction, together with the change that it is about: both are saved, or none. It throws when that fails, so the
 * transaction is undone. Returns the ID of the entry.
 *
 * On D1, which has no transactions, put `auditStatement` into the batch of the change.
 */
export async function recordAudit<S extends AuditSchema>(tx: PortableQuerier<S>, event: AuditEvent): Promise<string> {
  const [row] = await (tx as Querier<S>).insert(auditLog).values(rowOf(event)).returning({ id: auditLog.id })
  return row!.id
}

/** The query that saves an entry. It has not run yet: `db.batch([db.prepare(change), db.prepare(auditStatement(db, event))])` on D1. */
export function auditStatement<S extends AuditSchema>(db: PortableQuerier<S>, event: AuditEvent): SQLWrapper {
  // Only the SQL: the query of Drizzle would run as soon as somebody awaits it.
  return (db as Querier<S>).insert(auditLog).values(rowOf(event)).getSQL()
}

/**
 * Append an audit record. **Never throws** — a write failure is swallowed and
 * returned as `{ logged: false, error }` so it cannot break the operation being logged.
 *
 * CONTRACT (boundary spec amendment B): because failures are swallowed, this is the
 * *decoupled* form — call it **after the business commit, or fire-and-forget**.
 * Do NOT call it inside the caller's business transaction: a failed insert aborts the
 * whole Postgres tx while the swallow hides it, so the mutation can commit with the
 * audit row silently dropped. Inside a transaction, call `recordAudit`.
 */
export async function logAudit<S extends AuditSchema>(
  db: PortableQuerier<S>,
  event: AuditEvent,
): Promise<LogAuditResult> {
  try {
    const [row] = await (db as Querier<S>)
      .insert(auditLog)
      .values(rowOf(event))
      .returning({ id: auditLog.id })

    return { logged: true, id: row!.id }
  } catch (error) {
    return { logged: false, error }
  }
}
