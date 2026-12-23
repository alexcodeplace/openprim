import { and, eq, sql } from 'drizzle-orm'
import { isTransactionCapabilityError, type PostgresTransaction, type TransactionalDatabase } from '@openprim/db'
import { UserActivationError, isUserActivationError } from '../user-activation.js'
import { hasD1Storage } from './d1-session-storage.js'
import { revokeServiceTokensForUser } from './service-token.js'
import { bumpSessionVersion } from './refresh.js'
import type { CustomAuthSchema } from './schema.js'

/** Re-enable only the existing identity; no previously issued credential is restored. */
export async function reactivateUser<S extends Record<string, unknown>>(
  db: TransactionalDatabase<S> | PostgresTransaction<S>, tables: CustomAuthSchema, userId: string,
): Promise<void> {
  if (typeof userId !== 'string' || !userId.length || userId.length > 256 || userId.trim() !== userId
    || /[\x00-\x1f\x7f\ud800-\udfff]/u.test(userId)) throw new UserActivationError('AUTH_ACTIVATION_INVALID_INPUT')
  const id = userId
  try {
    if (hasD1Storage(db)) {
      const { authUsers, userSessions, serviceTokens } = tables
      const disabled = and(eq(authUsers.id, id), eq(authUsers.status, 'disabled'))
      const column = (field: { name: string }) => sql.identifier(field.name)
      const revoke = (table: typeof userSessions | typeof serviceTokens) => db.prepare(sql`
        update ${table} set ${column(table.status)} = 'revoked'
        where ${eq(table.userId, id)} and exists (select 1 from ${authUsers} where ${disabled})
      `)
      // The account comes last, because the others ask whether it was disabled.
      await db.batch([revoke(userSessions), revoke(serviceTokens), db.prepare(sql`
        update ${authUsers} set ${column(authUsers.status)} = 'active', ${column(authUsers.sessionVersion)} = ${column(authUsers.sessionVersion)} + 1
        where ${disabled}
      `)])
      const [user] = await db.select({ status: authUsers.status }).from(authUsers).where(eq(authUsers.id, id)).limit(1)
      if (!user) throw new UserActivationError('AUTH_ACTIVATION_NOT_FOUND')
      if (user.status !== 'active') throw new UserActivationError('AUTH_ACTIVATION_INTEGRITY')
      return
    }
    await db.transaction(async tx => {
      const [original] = await tx.select({ id: tables.authUsers.id, status: tables.authUsers.status })
        .from(tables.authUsers).where(eq(tables.authUsers.id, id)).limit(1).for('update')
      if (!original) throw new UserActivationError('AUTH_ACTIVATION_NOT_FOUND')
      if (original.status === 'active') return
      if (original.status !== 'disabled') throw new UserActivationError('AUTH_ACTIVATION_INTEGRITY')
      await tx.update(tables.userSessions).set({ status: 'revoked' }).where(eq(tables.userSessions.userId, id))
      await revokeServiceTokensForUser(tx, tables.serviceTokens, id)
      const version = await bumpSessionVersion(tx, tables.authUsers, id)
      const [enabled] = await tx.update(tables.authUsers).set({ status: 'active' })
        .where(and(eq(tables.authUsers.id, id), eq(tables.authUsers.status, 'disabled')))
        .returning({ id: tables.authUsers.id, status: tables.authUsers.status, version: tables.authUsers.sessionVersion })
      if (!enabled || enabled.id !== id || enabled.status !== 'active' || enabled.version !== version) {
        throw new UserActivationError('AUTH_ACTIVATION_INTEGRITY')
      }
    })
  } catch (error) {
    if (isUserActivationError(error) || isTransactionCapabilityError(error)) throw error
    throw new UserActivationError('AUTH_ACTIVATION_UNAVAILABLE')
  }
}
