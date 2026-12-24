import { and, eq } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import type { PortableQuerier } from '@openprim/db/sqlite/d1'
import { sha256 } from '@openprim/util/crypto'
import { generateOpaqueToken } from '@openprim/util/tokens'
import type { SessionUser } from '../types.js'
import { afterRow } from '../after-row.js'
import { parseRoles } from '../roles.js'
import type { authUsers, serviceTokens } from './schema.js'

const LAST_USED_THROTTLE_MS = 60 * 60 * 1000 // ~hourly — avoid a write on every agent request

export type ServiceKey = {
  id: string
  /** Whose key it is. */
  userId: string
  label: string
  createdAt: Date
  /** Null when it works until you revoke it. */
  expiresAt: Date | null
  /** To the hour. */
  lastUsedAt: Date | null
}

/** Keys for scripts and agents. Each belongs to a user and can do what this user can do at that moment. */
export type ServiceKeys = {
  /** Show `key` once: the database keeps only its hash. */
  issue(input: { userId: string; label: string; expiresAt?: Date | null }): Promise<{ id: string; key: string }>
  /** Whose key this is, or null. `auth.require` asks this by itself for `Authorization: Bearer …`. */
  verify(key: string): Promise<SessionUser | null>
  /** The keys of one user, or of everybody, without those that were revoked. Oldest first. */
  list(options?: { userId?: string; limit?: number; cursor?: string | null }): Promise<{ items: ServiceKey[]; nextCursor: string | null }>
  /** False when this user has no such key, or it was revoked before. */
  revoke(input: { id: string; userId: string }): Promise<boolean>
}

export function serviceKeys<S extends Record<string, unknown>>(
  client: PortableQuerier<S>,
  { authUsers: users, serviceTokens: tokens }: { authUsers: typeof authUsers; serviceTokens: typeof serviceTokens },
): ServiceKeys {
  // The queries mean the same on Postgres and D1, so they are written once, with the types of PostgreSQL.
  const db = client as Querier<S>
  return {
    async issue({ userId, label, expiresAt = null }) {
      const id = crypto.randomUUID()
      const key = generateOpaqueToken()
      await db.insert(tokens).values({
        id, userId, tokenHash: await sha256(key), label, expiresAt, status: 'active', createdAt: new Date(), lastUsedAt: null,
      })
      return { id, key }
    },

    async verify(key) {
      // A request can leave it out.
      if (typeof key !== 'string') return null
      const now = new Date()
      const [row] = await db
        .select({ id: tokens.id, userId: tokens.userId, expiresAt: tokens.expiresAt, lastUsedAt: tokens.lastUsedAt, roles: users.roles })
        .from(tokens)
        .innerJoin(users, eq(tokens.userId, users.id))
        .where(and(
          eq(tokens.tokenHash, await sha256(key)),
          eq(tokens.status, 'active'),
          // A key of somebody who was disabled does not work, even before it is revoked.
          eq(users.status, 'active'),
        ))
        .limit(1)
      // Written so that a date that can't be read counts as over. D1 keeps dates as text.
      if (!row || (row.expiresAt && !(row.expiresAt > now))) return null

      if (now.getTime() - (row.lastUsedAt ? new Date(row.lastUsedAt).getTime() : 0) >= LAST_USED_THROTTLE_MS) {
        try {
          await db.update(tokens).set({ lastUsedAt: now }).where(eq(tokens.id, row.id))
        } catch {
          // Good to know, and never a reason to refuse a key.
        }
      }
      return { userId: row.userId, sessionId: 'svc:' + row.id, roles: parseRoles(row.roles) }
    },

    async list({ userId, limit = 100, cursor } = {}) {
      const size = Math.min(Math.max(Math.trunc(limit) || 100, 1), 200)
      const rows = await db
        .select({
          id: tokens.id, userId: tokens.userId, label: tokens.label, createdAt: tokens.createdAt, expiresAt: tokens.expiresAt, lastUsedAt: tokens.lastUsedAt,
        })
        .from(tokens)
        .where(and(eq(tokens.status, 'active'), userId === undefined ? undefined : eq(tokens.userId, userId), afterRow(tokens, cursor)))
        .orderBy(tokens.createdAt, tokens.id)
        .limit(size + 1)
      const items = rows.slice(0, size)
      return { items, nextCursor: rows.length > size ? items.at(-1)!.id : null }
    },

    async revoke({ id, userId }) {
      const revoked = await db.update(tokens).set({ status: 'revoked' })
        .where(and(eq(tokens.id, id), eq(tokens.userId, userId), eq(tokens.status, 'active'))).returning({ id: tokens.id })
      return revoked.length > 0
    },
  }
}

/** Ends every key of a user, in the transaction that disables them or gives them a new password. */
export async function revokeServiceKeys<S extends Record<string, unknown>>(db: Querier<S>, tokens: typeof serviceTokens, userId: string): Promise<void> {
  await db.update(tokens).set({ status: 'revoked' }).where(eq(tokens.userId, userId))
}
