import { sha256 } from '@openprim/util/crypto'
import { and, eq, gt, ne, or, sql } from 'drizzle-orm'
import type { PostgresTransaction, Querier, TransactionalDatabase } from '@openprim/db'
import { AuthError } from '../errors.js'
import { parseRoles } from '../roles.js'
import { hasD1Storage, revokeD1RefreshReplay } from './d1-session-storage.js'
import { issueRefreshToken, refreshTokenSession } from './refresh-token.js'
import { authUsers, userSessions } from './schema.js'
import { signSession, ACCESS_TOKEN_TTL_SECS } from './session.js'

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000
/** Requests that run side by side all bring the token that the first of them replaces. */
export const GRACE_WINDOW_MS = 60_000
/** Two requests that change one session at the same moment are done after the second look. */
const LOOKS = 5

/** What an access token says about the refresh token that went out with it. Enough to find it, and of no use to anybody. */
export const renewalOf = (refreshTokenHash: string): string => refreshTokenHash.slice(0, 16)

export class RefreshTransactionIsolationError extends AuthError {
  override readonly name = 'RefreshTransactionIsolationError'
  readonly code = 'AUTH_REFRESH_TRANSACTION_ISOLATION'

  constructor() {
    super('Refresh token replay revocation requires a READ COMMITTED transaction')
  }
}

export type SessionUserRow = {
  sessionId: string
  userId: string
  sessionVersion: number
  roles: string[]
}

export type RotateRefreshResult =
  | {
      kind: 'rotated'
      user: SessionUserRow
      accessToken: string
      refreshToken: string
    }
  | {
      kind: 'grace'
      user: SessionUserRow
      accessToken: string
    }
  | {
      kind: 'reuse_detected'
      userId: string
      sessionId: string
      newSessionVersion: number
    }
  | { kind: 'invalid' }

const mintAccessToken = (user: SessionUserRow, jwtSecrets: string[], refreshTokenHash?: string): Promise<string> =>
  signSession({
    sub: user.userId,
    sid: user.sessionId,
    sv: user.sessionVersion,
    ...(refreshTokenHash === undefined ? {} : { jti: renewalOf(refreshTokenHash) }),
  }, jwtSecrets[0]!, ACCESS_TOKEN_TTL_SECS)

/**
 * New tokens for a refresh token. Each one works once, and what a second use means depends on the token that took its place:
 *
 * - Less than a minute ago: another request of the same page was faster. This one gets an access token.
 * - Nobody has used it: its answer never arrived. It is over, and another one takes its place.
 * - Somebody has used it: two sides have the same session, and one of them is a thief. All sessions of the user end.
 *
 * Whoever got an answer shows it with the next request, because the access token names its refresh token (`jti`).
 * Use a transactional adapter or a caller transaction with READ COMMITTED isolation.
 */
export async function rotateRefreshToken<S extends Record<string, unknown>>(
  db: TransactionalDatabase<S> | PostgresTransaction<S>,
  tables: { authUsers: typeof authUsers; userSessions: typeof userSessions },
  rawRefreshToken: string,
  jwtSecrets: string[],
): Promise<RotateRefreshResult> {
  // Untyped callers may pass a missing cookie.
  if (typeof rawRefreshToken !== 'string') return { kind: 'invalid' }
  const sessions = tables.userSessions
  const hash = await sha256(rawRefreshToken)
  // The signature names the session, however long ago the token was replaced. A token of the older format is only known by its hash.
  const named = await refreshTokenSession(rawRefreshToken, jwtSecrets)

  for (let look = 0; look < LOOKS; look++) {
    const now = new Date()
    const [row] = await db
      .select({
        sessionId: sessions.id,
        userId: sessions.userId,
        currentHash: sessions.refreshTokenHash,
        previousHash: sessions.previousRefreshTokenHash,
        unusedHash: sessions.unusedRefreshTokenHash,
        lastRefreshedAt: sessions.lastRefreshedAt,
        sessionVersion: tables.authUsers.sessionVersion,
        roles: tables.authUsers.roles,
        userStatus: tables.authUsers.status,
      })
      .from(sessions)
      .innerJoin(tables.authUsers, eq(sessions.userId, tables.authUsers.id))
      .where(and(
        named === null ? or(eq(sessions.refreshTokenHash, hash), eq(sessions.previousRefreshTokenHash, hash)) : eq(sessions.id, named),
        // Only a live session can end the others: a token from one that ran out proves nothing about them.
        eq(sessions.status, 'active'),
        gt(sessions.expiresAt, now),
      ))
      .limit(1)
    if (!row || row.userStatus !== 'active') return { kind: 'invalid' }
    const user: SessionUserRow = {
      sessionId: row.sessionId,
      userId: row.userId,
      sessionVersion: row.sessionVersion,
      roles: parseRoles(row.roles),
    }

    const isCurrent = row.currentHash === hash
    const isPrevious = !isCurrent && row.previousHash === hash
    if (isPrevious && row.lastRefreshedAt && row.lastRefreshedAt.getTime() > now.getTime() - GRACE_WINDOW_MS) {
      return { kind: 'grace', user, accessToken: await mintAccessToken(user, jwtSecrets) }
    }
    const answerWasLost = isPrevious && row.unusedHash === row.currentHash
    if (!isCurrent && !answerWasLost) return endAllSessions(db, tables, { userId: row.userId, sessionId: row.sessionId, tokenHash: hash })

    const refreshToken = await issueRefreshToken(row.sessionId, jwtSecrets[0]!)
    const newHash = await sha256(refreshToken)
    const [changed] = await db
      .update(sessions)
      .set({
        refreshTokenHash: newHash,
        // This one, also after a lost answer: it is what the browser still has, and the next answer can get lost, too.
        previousRefreshTokenHash: hash,
        unusedRefreshTokenHash: newHash,
        lastRefreshedAt: now,
        expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
      })
      .where(and(
        eq(sessions.id, row.sessionId),
        eq(sessions.status, 'active'),
        eq(sessions.refreshTokenHash, row.currentHash),
        answerWasLost ? eq(sessions.unusedRefreshTokenHash, row.currentHash) : undefined,
      ))
      .returning({ id: sessions.id })
    if (changed) return { kind: 'rotated', user, accessToken: await mintAccessToken(user, jwtSecrets, newHash), refreshToken }
    // Another request changed the session in between, so what this token means has to be found out again.
  }
  throw new Error('the session changed again and again while it was renewed')
}

/** Ends all sessions of a user, unless the one of the replayed token has ended already. */
async function endAllSessions<S extends Record<string, unknown>>(
  db: TransactionalDatabase<S> | PostgresTransaction<S>,
  tables: { authUsers: typeof authUsers; userSessions: typeof userSessions },
  replay: { userId: string; sessionId: string; tokenHash: string },
): Promise<RotateRefreshResult> {
  if (hasD1Storage(db)) return revokeD1RefreshReplay(db, tables, replay)
  return db.transaction(async (tx): Promise<RotateRefreshResult> => {
    // A nested transaction inherits the caller's isolation. The session query needs a fresh snapshot after locking.
    const [settings] = await tx.execute<{ isolation: string }>(sql`
      select current_setting('transaction_isolation') as isolation
    `)
    if (settings?.isolation !== 'read committed') throw new RefreshTransactionIsolationError()

    const [user] = await tx
      .select({ id: tables.authUsers.id })
      .from(tables.authUsers)
      .where(eq(tables.authUsers.id, replay.userId))
      .for('no key update')
    if (!user) return { kind: 'invalid' }

    // A competing replay or revocation may have ended the session before we acquired the account lock.
    // The observed replay remains valid if its active session rotates again.
    const [replayedSession] = await tx
      .select({ id: tables.userSessions.id })
      .from(tables.userSessions)
      .where(and(
        eq(tables.userSessions.id, replay.sessionId),
        eq(tables.userSessions.userId, user.id),
        eq(tables.userSessions.status, 'active'),
        // The lookup may have read an older row, where this token was not current yet.
        ne(tables.userSessions.refreshTokenHash, replay.tokenHash),
      ))
      .for('no key update')
    if (!replayedSession) return { kind: 'invalid' }

    const newSessionVersion = await bumpSessionVersion(tx, tables.authUsers, user.id)
    await tx
      .update(tables.userSessions)
      .set({ status: 'revoked' })
      .where(eq(tables.userSessions.userId, user.id))
    return { kind: 'reuse_detected', userId: user.id, sessionId: replayedSession.id, newSessionVersion }
  }, { isolationLevel: 'read committed' })
}

export async function bumpSessionVersion<S extends Record<string, unknown>>(
  db: Querier<S>,
  usersTable: typeof authUsers,
  userId: string,
): Promise<number> {
  const [row] = await db
    .update(usersTable)
    .set({ sessionVersion: sql`${usersTable.sessionVersion} + 1` })
    .where(eq(usersTable.id, userId))
    .returning({ sessionVersion: usersTable.sessionVersion })
  if (!row) throw new Error(`bumpSessionVersion: user not found (${userId})`)
  return row.sessionVersion
}
