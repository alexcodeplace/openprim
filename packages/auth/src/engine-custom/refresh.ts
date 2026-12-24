import { and, eq, gt, ne, sql } from 'drizzle-orm'
import type { PostgresTransaction, Querier, TransactionalDatabase } from '@openprim/db'
import { hashToken } from '@openprim/util/tokens'
import { AuthError } from '../errors.js'
import { hasD1Storage, revokeD1RefreshReplay } from './d1-session-storage.js'
import { issueRefreshToken, refreshTokenSession } from './refresh-token.js'
import { authUsers, userSessions } from './schema.js'
import { signSession, ACCESS_TOKEN_TTL_SECS } from './session.js'

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const GRACE_WINDOW_MS = 60_000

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
      kind: 'race_lost'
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

function parseRoles(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? (parsed as string[]) : ['user']
  } catch {
    return ['user']
  }
}

async function mintAccessToken(
  user: SessionUserRow,
  jwtSecrets: string[],
): Promise<string> {
  return signSession(
    {
      sub: user.userId,
      sid: user.sessionId,
      sv: user.sessionVersion,
    },
    jwtSecrets[0]!,
    ACCESS_TOKEN_TTL_SECS,
  )
}

/** Use a transactional adapter or a caller transaction with READ COMMITTED isolation. */
export async function rotateRefreshToken<S extends Record<string, unknown>>(
  db: TransactionalDatabase<S> | PostgresTransaction<S>,
  tables: { authUsers: typeof authUsers; userSessions: typeof userSessions },
  rawRefreshToken: string,
  jwtSecrets: string[],
): Promise<RotateRefreshResult> {
  const oldHash = await hashToken(rawRefreshToken)
  const now = new Date()

  const [row] = await db
    .select({
      sessionId: tables.userSessions.id,
      userId: tables.userSessions.userId,
      sessionVersion: tables.authUsers.sessionVersion,
      roles: tables.authUsers.roles,
      userStatus: tables.authUsers.status,
    })
    .from(tables.userSessions)
    .innerJoin(tables.authUsers, eq(tables.userSessions.userId, tables.authUsers.id))
    .where(
      and(
        eq(tables.userSessions.refreshTokenHash, oldHash),
        eq(tables.userSessions.status, 'active'),
        gt(tables.userSessions.expiresAt, now),
      ),
    )
    .limit(1)

  if (!row) {
    const graceCutoff = new Date(now.getTime() - GRACE_WINDOW_MS)
    const [graceRow] = await db
      .select({
        sessionId: tables.userSessions.id,
        userId: tables.userSessions.userId,
        sessionVersion: tables.authUsers.sessionVersion,
        roles: tables.authUsers.roles,
        userStatus: tables.authUsers.status,
      })
      .from(tables.userSessions)
      .innerJoin(tables.authUsers, eq(tables.userSessions.userId, tables.authUsers.id))
      .where(
        and(
          eq(tables.userSessions.previousRefreshTokenHash, oldHash),
          gt(tables.userSessions.lastRefreshedAt, graceCutoff),
          eq(tables.userSessions.status, 'active'),
          gt(tables.userSessions.expiresAt, now),
        ),
      )
      .limit(1)

    if (graceRow) {
      if (graceRow.userStatus === 'disabled') return { kind: 'invalid' }
      const user: SessionUserRow = {
        sessionId: graceRow.sessionId,
        userId: graceRow.userId,
        sessionVersion: graceRow.sessionVersion,
        roles: parseRoles(graceRow.roles),
      }
      return { kind: 'grace', user, accessToken: await mintAccessToken(user, jwtSecrets) }
    }

    // Only a live session can trigger replay revocation: a token from one that ran out proves nothing about the others.
    const live = and(eq(tables.userSessions.status, 'active'), gt(tables.userSessions.expiresAt, now))
    const activeReplay = and(eq(tables.userSessions.previousRefreshTokenHash, oldHash), live)
    let [reuseRow] = await db
      .select({
        sessionId: tables.userSessions.id,
        userId: tables.userSessions.userId,
      })
      .from(tables.userSessions)
      .where(activeReplay)
      .limit(1)

    if (!reuseRow) {
      // The row keeps only one superseded hash. The signature recognises a token from any earlier rotation.
      const sessionId = await refreshTokenSession(rawRefreshToken, jwtSecrets)
      if (sessionId !== null) {
        ;[reuseRow] = await db
          .select({
            sessionId: tables.userSessions.id,
            userId: tables.userSessions.userId,
          })
          .from(tables.userSessions)
          .where(
            and(
              eq(tables.userSessions.id, sessionId),
              ne(tables.userSessions.refreshTokenHash, oldHash),
              live,
            ),
          )
          .limit(1)
      }
    }

    if (reuseRow) {
      if (hasD1Storage(db)) return revokeD1RefreshReplay(db, tables, { ...reuseRow, tokenHash: oldHash })
      return db.transaction(async (tx): Promise<RotateRefreshResult> => {
        // A nested transaction inherits the caller's isolation. The session query needs a fresh snapshot after locking.
        const [settings] = await tx.execute<{ isolation: string }>(sql`
          select current_setting('transaction_isolation') as isolation
        `)
        if (settings?.isolation !== 'read committed') throw new RefreshTransactionIsolationError()

        const [user] = await tx
          .select({ id: tables.authUsers.id })
          .from(tables.authUsers)
          .where(eq(tables.authUsers.id, reuseRow.userId))
          .for('no key update')
        if (!user) return { kind: 'invalid' }

        // A competing replay or revocation may have ended the session before we acquired the account lock.
        // The observed replay remains valid if its active session rotates again.
        const [replayedSession] = await tx
          .select({ id: tables.userSessions.id })
          .from(tables.userSessions)
          .where(and(
            eq(tables.userSessions.id, reuseRow.sessionId),
            eq(tables.userSessions.userId, user.id),
            eq(tables.userSessions.status, 'active'),
            // The lookup may have read an older row, where this token was not current yet.
            ne(tables.userSessions.refreshTokenHash, oldHash),
          ))
          .for('no key update')
        if (!replayedSession) return { kind: 'invalid' }

        const newSessionVersion = await bumpSessionVersion(tx, tables.authUsers, user.id)
        await tx
          .update(tables.userSessions)
          .set({ status: 'revoked' })
          .where(eq(tables.userSessions.userId, user.id))
        return {
          kind: 'reuse_detected',
          userId: user.id,
          sessionId: replayedSession.id,
          newSessionVersion,
        }
      }, { isolationLevel: 'read committed' })
    }

    return { kind: 'invalid' }
  }

  if (row.userStatus === 'disabled') return { kind: 'invalid' }

  const user: SessionUserRow = {
    sessionId: row.sessionId,
    userId: row.userId,
    sessionVersion: row.sessionVersion,
    roles: parseRoles(row.roles),
  }

  const newRefreshToken = await issueRefreshToken(row.sessionId, jwtSecrets[0]!)
  const newHash = await hashToken(newRefreshToken)

  const updated = await db
    .update(tables.userSessions)
    .set({
      refreshTokenHash: newHash,
      previousRefreshTokenHash: oldHash,
      lastRefreshedAt: now,
      expiresAt: new Date(now.getTime() + SESSION_TTL_MS),
    })
    .where(eq(tables.userSessions.refreshTokenHash, oldHash))
    .returning({ id: tables.userSessions.id })

  const accessToken = await mintAccessToken(user, jwtSecrets)

  if (updated.length === 0) {
    return { kind: 'race_lost', user, accessToken }
  }

  return { kind: 'rotated', user, accessToken, refreshToken: newRefreshToken }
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
