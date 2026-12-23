import { eq, sql } from 'drizzle-orm'
import type { PostgresTransaction, TransactionalDatabase } from '@openprim/db'
import { UserNotFoundError } from '../index.js'
import { hasD1Storage } from './d1-session-storage.js'
import type { CustomAuthSchema } from './schema.js'
import { revokeServiceTokensForUser } from './service-token.js'

type Db<S extends Record<string, unknown>> = TransactionalDatabase<S> | PostgresTransaction<S>
/** Ends what the engine does not know, such as the tokens of connected apps. */
export type EndTokens<S extends Record<string, unknown>> = (db: Db<S>, userId: string) => Promise<void>

/** Changes the account and ends its sessions and tokens, all or nothing. */
export async function endUserSessions<S extends Record<string, unknown>>(
  db: Db<S>,
  { authUsers, userSessions, serviceTokens }: CustomAuthSchema,
  userId: string,
  { set = {}, keepTokens = false, endTokens }: { set?: { passwordHash?: string; status?: 'disabled' }; keepTokens?: boolean; endTokens?: EndTokens<S> },
): Promise<void> {
  const notFound = () => new UserNotFoundError(`user not found: ${userId}`, userId)
  if (hasD1Storage(db)) {
    const column = (field: { name: string }) => sql.identifier(field.name)
    const changes = [
      sql`${column(authUsers.sessionVersion)} = ${column(authUsers.sessionVersion)} + 1`,
      ...(set.passwordHash === undefined ? [] : [sql`${column(authUsers.passwordHash)} = ${set.passwordHash}`]),
      ...(set.status === undefined ? [] : [sql`${column(authUsers.status)} = ${set.status}`]),
    ]
    const revoke = (table: typeof userSessions | typeof serviceTokens) =>
      db.prepare(sql`update ${table} set ${column(table.status)} = 'revoked' where ${eq(table.userId, userId)}`)
    const [changed] = await db.batch([
      db.prepare<{ id: string }>(sql`update ${authUsers} set ${sql.join(changes, sql`, `)} where ${eq(authUsers.id, userId)} returning ${column(authUsers.id)}`),
      revoke(userSessions),
      ...(keepTokens ? [] : [revoke(serviceTokens)]),
    ])
    if (changed.length === 0) throw notFound()
    if (!keepTokens) await endTokens?.(db, userId)
    return
  }
  await db.transaction(async (tx) => {
    // The account first: it waits for a sign-in that is under way, and the next statement then sees the session of that sign-in.
    const [changed] = await tx.update(authUsers)
      .set({ ...set, sessionVersion: sql`${authUsers.sessionVersion} + 1` })
      .where(eq(authUsers.id, userId))
      .returning({ id: authUsers.id })
    if (!changed) throw notFound()
    await tx.update(userSessions).set({ status: 'revoked' }).where(eq(userSessions.userId, userId))
    if (keepTokens) return
    await revokeServiceTokensForUser(tx, serviceTokens, userId)
    await endTokens?.(tx, userId)
  }, { isolationLevel: 'read committed' })
}
