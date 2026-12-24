import { and, eq } from 'drizzle-orm'
import { getTransactionIdentity, type PostgresTransaction, type Querier } from '@openprim/db'
import { affiliateEnrollmentsTable } from '@openprim/affiliate/schema'
import { programTerms, type ProgramsDbSchema } from './schema.js'
import { ProgramError, safely } from './errors.js'
import { databaseNow, enrollmentView, lockEnrollment } from './rows.js'
import * as validate from './validate.js'
import type { Actor } from '@openprim/util/actor'
import type { EnrollAffiliateInput, ProgramEnrollment, SetAffiliateEnrollmentStatusInput } from './types.js'

export async function enrollAffiliate<S extends ProgramsDbSchema>(
  tx: PostgresTransaction<S>, requester: Actor, input: EnrollAffiliateInput,
): Promise<ProgramEnrollment> {
  getTransactionIdentity(tx)
  const actor = validate.person(requester)
  validate.object(input, 'input')
  if (input.accepted !== true) throw new ProgramError('PROGRAM_INVALID_INPUT', 'accepted')
  const termsVersion = validate.trimmed(input.termsVersion, 'termsVersion', 128)
  return safely(() => tx.transaction(async inner => {
    const now = await databaseNow(inner)
    await inner.insert(affiliateEnrollmentsTable).values({ userId: actor.userId, status: 'active',
      tosVersion: termsVersion, tosAcceptedAt: now, enrolledAt: now,
    }).onConflictDoNothing({ target: affiliateEnrollmentsTable.userId })
    const row = await lockEnrollment(inner, actor.userId)
    if (!row) throw new ProgramError('PROGRAM_INTEGRITY')
    // Preserve the original consent even when this enrollment predates the capability.
    await inner.insert(programTerms).values({ enrollmentId: row.id, termsVersion: row.tosVersion, acceptedAt: row.tosAcceptedAt }).onConflictDoNothing()
    const [accepted] = await inner.insert(programTerms).values({ enrollmentId: row.id, termsVersion, acceptedAt: now })
      .onConflictDoNothing().returning()
    if (!accepted) return enrollmentView(row)
    const [updated] = await inner.update(affiliateEnrollmentsTable).set({ tosVersion: termsVersion, tosAcceptedAt: now })
      .where(and(eq(affiliateEnrollmentsTable.id, row.id), eq(affiliateEnrollmentsTable.userId, actor.userId))).returning()
    if (!updated) throw new ProgramError('PROGRAM_INTEGRITY')
    return enrollmentView(updated)
  }))
}

export async function getAffiliateEnrollment<S extends ProgramsDbSchema>(
  q: Querier<S>, requester: Actor, ownerUserId: string,
): Promise<ProgramEnrollment | null> {
  const actor = validate.actor(requester)
  const ownerId = validate.uuid(ownerUserId, 'ownerUserId')
  if (!actor.isAdmin && actor.userId !== ownerId) return null
  return safely(async () => {
    const [row] = await q.select().from(affiliateEnrollmentsTable).where(eq(affiliateEnrollmentsTable.userId, ownerId))
    return row ? enrollmentView(row) : null
  })
}

export async function setAffiliateEnrollmentStatus<S extends ProgramsDbSchema>(
  tx: PostgresTransaction<S>, requester: Actor, input: SetAffiliateEnrollmentStatusInput,
): Promise<ProgramEnrollment> {
  getTransactionIdentity(tx)
  const actor = validate.actor(requester)
  if (!actor.isAdmin) throw new ProgramError('PROGRAM_FORBIDDEN')
  validate.object(input, 'input')
  const ownerId = validate.uuid(input.ownerUserId, 'ownerUserId')
  const status = input.status
  if (status !== 'active' && status !== 'suspended' && status !== 'revoked') throw new ProgramError('PROGRAM_INVALID_INPUT', 'status')
  const reason = status === 'active' ? input.reason : validate.trimmed(input.reason, 'reason', 500)
  if (status === 'active' && reason !== null) throw new ProgramError('PROGRAM_INVALID_INPUT', 'reason')
  return safely(() => tx.transaction(async inner => {
    const row = await lockEnrollment(inner, ownerId)
    if (!row) throw new ProgramError('PROGRAM_NOT_FOUND')
    const now = await databaseNow(inner)
    const [updated] = await inner.update(affiliateEnrollmentsTable).set({ status,
      suspendedAt: status === 'active' ? null : now, suspendedReason: reason,
    }).where(and(eq(affiliateEnrollmentsTable.id, row.id), eq(affiliateEnrollmentsTable.userId, ownerId))).returning()
    if (!updated) throw new ProgramError('PROGRAM_INTEGRITY')
    return enrollmentView(updated)
  }))
}
