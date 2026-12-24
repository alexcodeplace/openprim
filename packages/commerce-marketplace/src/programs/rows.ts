import { and, eq, sql } from 'drizzle-orm'
import type { PostgresTransaction, Querier } from '@openprim/db'
import { affiliateEnrollmentsTable, referralLinksTable } from '@openprim/affiliate/schema'
import type { ProgramsDbSchema } from './schema.js'
import { ProgramError } from './errors.js'
import type { ProgramEnrollment, ProgramLink } from './types.js'

export type LinkRow = typeof referralLinksTable.$inferSelect
export type EnrollmentRow = typeof affiliateEnrollmentsTable.$inferSelect
export async function databaseNow<S extends ProgramsDbSchema>(q: Querier<S>): Promise<Date> {
  const result = await q.execute(sql`SELECT date_trunc('milliseconds', clock_timestamp())::text AS value`)
  const rows = Array.isArray(result) ? result : (result as { rows?: unknown[] })?.rows
  const row = rows?.[0] as { value?: unknown } | undefined
  const now = typeof row?.value === 'string' ? new Date(row.value) : new Date(NaN)
  if (!Number.isFinite(now.getTime())) throw new ProgramError('PROGRAM_INTEGRITY')
  return now
}
export function enrollmentView(row: EnrollmentRow): ProgramEnrollment {
  if (!['active', 'suspended', 'revoked'].includes(row.status)) throw new ProgramError('PROGRAM_INTEGRITY')
  return { id: row.id, userId: row.userId, status: row.status,
    termsVersion: row.tosVersion, termsAcceptedAt: new Date(row.tosAcceptedAt), enrolledAt: new Date(row.enrolledAt),
    suspendedAt: row.suspendedAt ? new Date(row.suspendedAt) : null, suspensionReason: row.suspendedReason }
}
export function linkView(row: LinkRow): ProgramLink {
  if (!row.programKey || !row.operationId || !row.targetPath) throw new ProgramError('PROGRAM_NOT_FOUND')
  return { id: row.id, ownerUserId: row.ownerUserId, programKey: row.programKey,
    kind: row.kind, code: row.code, targetPath: row.targetPath, active: row.active, createdAt: new Date(row.createdAt) }
}
export async function lockEnrollment<S extends ProgramsDbSchema>(tx: PostgresTransaction<S>, ownerId: string): Promise<EnrollmentRow | undefined> {
  const [row] = await tx.select().from(affiliateEnrollmentsTable).where(eq(affiliateEnrollmentsTable.userId, ownerId)).for('update')
  return row
}
/** Membership first, link second: shares the administrator/activation lock order. */
export async function lockEligibleLink<S extends ProgramsDbSchema>(tx: PostgresTransaction<S>, initial: LinkRow): Promise<LinkRow | undefined> {
  if (initial.kind === 'affiliate') {
    const member = await lockEnrollment(tx, initial.ownerUserId)
    if (!member || member.status !== 'active') return undefined
  }
  const [link] = await tx.select().from(referralLinksTable).where(and(
    eq(referralLinksTable.id, initial.id), eq(referralLinksTable.ownerUserId, initial.ownerUserId),
  )).for('update')
  if (!link || !link.active || !link.programKey || !link.operationId || !link.targetPath) return undefined
  if (link.kind !== initial.kind || link.programKey !== initial.programKey) throw new ProgramError('PROGRAM_INTEGRITY')
  return link
}
