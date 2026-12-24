import type { D1Client } from '@openprim/db/d1'
import { and, eq, ne, sql } from 'drizzle-orm'
import type { RotateRefreshResult } from './refresh.js'
import type { CustomAuthSchema } from './schema.js'

type D1Storage = Pick<D1Client, 'prepare' | 'batch'>

export function hasD1Storage(db: object): db is D1Storage {
  return !('transaction' in db) &&
    'prepare' in db && typeof db.prepare === 'function' &&
    'batch' in db && typeof db.batch === 'function'
}

export async function revokeD1RefreshReplay(
  db: D1Storage,
  { authUsers, userSessions }: Pick<CustomAuthSchema, 'authUsers' | 'userSessions'>,
  { tokenHash, ...replay }: { userId: string; sessionId: string; tokenHash: string },
): Promise<Extract<RotateRefreshResult, { kind: 'reuse_detected' | 'invalid' }>> {
  const version = sql.identifier(authUsers.sessionVersion.name)
  const status = sql.identifier(userSessions.status.name)
  const sameActiveSession = and(
    eq(userSessions.id, replay.sessionId),
    eq(userSessions.userId, replay.userId),
    eq(userSessions.status, 'active'),
    // The lookup may have read an older row, where this token was not current yet.
    ne(userSessions.refreshTokenHash, tokenHash),
  )
  const [updated] = await db.batch([
    db.prepare<{ sessionVersion: number }>(sql`
      update ${authUsers} set ${version} = ${version} + 1
      where ${eq(authUsers.id, replay.userId)}
        and exists (select 1 from ${userSessions} where ${sameActiveSession})
      returning ${version} as "sessionVersion"
    `),
    db.prepare(sql`
      update ${userSessions} set ${status} = 'revoked'
      where ${eq(userSessions.userId, replay.userId)} and changes() = 1
    `),
  ])
  const [account] = updated
  if (!account) return { kind: 'invalid' }
  return { kind: 'reuse_detected', ...replay, newSessionVersion: account.sessionVersion }
}
