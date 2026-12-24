import { and, eq, sql, type SQL } from 'drizzle-orm'
import type { PostgresTransaction, TransactionalDatabase } from '@openprim/db'
import type { D1BatchItem } from '@openprim/db/sqlite/d1'
import { LastOfRoleError, UserNotFoundError } from '../index.js'
import { hasD1Storage } from './d1-session-storage.js'
import type { AuthUsersTable, CustomAuthSchema } from './schema.js'
import { revokeServiceTokensForUser } from './service-token.js'

type Db<S extends Record<string, unknown>> = TransactionalDatabase<S> | PostgresTransaction<S>
/** Ends what the engine does not know, such as the tokens of connected apps. */
export type EndTokens<S extends Record<string, unknown>> = (db: Db<S>, userId: string) => Promise<void>

/** A quote inside a name, as JSON writes it, and a character that JSON never contains. */
const INNER_QUOTE = '\\"'
const PLACEHOLDER = '\u0001'

/** The roles are a JSON list in a text. Without the quotes inside names, only a whole name stands between two quotes. */
export function hasRole(db: object, users: AuthUsersTable, role: string): SQL {
  const name = JSON.stringify(role).replaceAll(INNER_QUOTE, PLACEHOLDER)
  return sql`${sql.raw(hasD1Storage(db) ? 'instr' : 'strpos')}(replace(${users.roles}, ${INNER_QUOTE}, ${PLACEHOLDER}), ${name}) > 0`
}

/** Changes the account, ends its access tokens and what `ends` says, all or nothing. */
export async function changeUser<S extends Record<string, unknown>>(
  db: Db<S>,
  tables: CustomAuthSchema,
  userId: string,
  { set = {}, ends, keepOne, endTokens }: {
    set?: { passwordHash?: string; roles?: string; status?: 'disabled' }
    ends?: 'sessions' | 'all'
    /** Refuses the change when this user is the last active one with the role. */
    keepOne?: string
    endTokens?: EndTokens<S>
  },
): Promise<void> {
  const { authUsers, userSessions, serviceTokens } = tables
  const notFound = () => new UserNotFoundError(`user not found: ${userId}`, userId)
  const holders = keepOne === undefined ? undefined : and(eq(authUsers.status, 'active'), hasRole(db, authUsers, keepOne))

  if (hasD1Storage(db)) {
    const column = (field: { name: string }) => sql.identifier(field.name)
    const values = Object.entries(set).flatMap(([name, value]) => value === undefined ? []
      : [sql`${column(authUsers[name as keyof typeof set])} = ${value}`])
    const allowed = holders
      ? sql`${eq(authUsers.id, userId)} and (not (${holders}) or (select count(*) from ${authUsers} where ${holders}) > 1)`
      : eq(authUsers.id, userId)
    const revoke = (table: typeof userSessions | typeof serviceTokens) => db.prepare(sql`
      update ${table} set ${column(table.status)} = 'revoked'
      where ${eq(table.userId, userId)} and exists (select 1 from ${authUsers} where ${allowed})
    `)
    // The account comes last, because the others ask whether this user may be changed.
    const statements: D1BatchItem[] = [
      ...(ends ? [revoke(userSessions)] : []),
      ...(ends === 'all' ? [revoke(serviceTokens)] : []),
      db.prepare(sql`
        update ${authUsers} set ${sql.join([...values, sql`${column(authUsers.sessionVersion)} = ${column(authUsers.sessionVersion)} + 1`], sql`, `)}
        where ${allowed} returning ${column(authUsers.id)}
      `),
    ]
    const results = await db.batch(statements as [D1BatchItem, ...D1BatchItem[]])
    if (results.at(-1)?.length === 0) {
      const [user] = await db.select({ id: authUsers.id }).from(authUsers).where(eq(authUsers.id, userId)).limit(1)
      throw user && keepOne !== undefined ? new LastOfRoleError(keepOne) : notFound()
    }
    if (ends === 'all') await endTokens?.(db, userId)
    return
  }

  await db.transaction(async (tx) => {
    if (holders && keepOne !== undefined) {
      // Everybody who changes one of them waits here for the others, so two at the same moment can not remove the last two.
      const left = await tx.select({ id: authUsers.id }).from(authUsers).where(holders).orderBy(authUsers.id).for('no key update')
      if (left.length === 1 && left[0]!.id === userId) throw new LastOfRoleError(keepOne)
    }
    // The account first: it waits for a sign-in that is under way, and the next statement then sees the session of that sign-in.
    const [changed] = await tx.update(authUsers)
      .set({ ...set, sessionVersion: sql`${authUsers.sessionVersion} + 1` })
      .where(eq(authUsers.id, userId))
      .returning({ id: authUsers.id })
    if (!changed) throw notFound()
    if (ends) await tx.update(userSessions).set({ status: 'revoked' }).where(eq(userSessions.userId, userId))
    if (ends !== 'all') return
    await revokeServiceTokensForUser(tx, serviceTokens, userId)
    await endTokens?.(tx, userId)
  }, { isolationLevel: 'read committed' })
}
