import { and, eq, isNull } from 'drizzle-orm'
import type { Querier } from '@openprim/db'
import type { PortableQuerier } from '@openprim/db/d1'
import { sha256 } from '@openprim/util/crypto'
import { generateOpaqueToken, verifyToken } from '@openprim/util/tokens'
import { afterRow } from '../after-row.js'
import { apiKeys } from './schema.js'

export { pushSchema } from './migrate.js'
export { apiKeys, apiKeysCreationSql, apiKeysD1Sql, apiKeysSchema } from './schema.js'
export type { ApiKeysSchema } from './schema.js'

const LAST_USED_THROTTLE_MS = 60 * 60 * 1000

export type ApiKey = {
  id: string
  /** Whose key it is: a user, a team or a website. You decide. */
  owner: string
  /** What its owner calls it, such as `Backup`. Left out when it was made without a name. */
  name?: string
  /** What the key may do. */
  capabilities: string[]
  createdAt: Date
  /** Null when it works until you revoke it. */
  expiresAt: Date | null
  /** To the hour. */
  lastUsedAt: Date | null
}

/** Keys with permissions of their own. For a key that can do what a user can do, take `auth.keys` of `createCustomAuth`. */
export type ApiKeys = {
  /**
   * Show `key` once: the database keeps only its hash. Check first that the signed-in user may do all of this themselves. With a `name` of up
   * to 100 characters, people know later which key they can revoke. A version of this package whose `issue` takes no `name` refuses such a
   * key, so update every server before the first one, and don't go back after it.
   */
  issue(input: { owner: string; name?: string; capabilities: readonly string[]; expiresAt?: Date | null }): Promise<{ id: string; key: string }>
  /** Whose key this is and what it may do. Null when it is wrong, revoked or too old. */
  verify(key: string): Promise<Pick<ApiKey, 'id' | 'owner' | 'capabilities'> | null>
  /** The keys of one owner, or of everybody, without those that were revoked. Oldest first. */
  list(options?: { owner?: string; limit?: number; cursor?: string | null }): Promise<{ items: ApiKey[]; nextCursor: string | null }>
  /** False when this owner has no such key, or it was revoked before. */
  revoke(input: { id: string; owner: string }): Promise<boolean>
  /** Ends every key of this owner, for example in `endTokens` of `createCustomAuth`. */
  revokeAll(owner: string): Promise<void>
}

export type ApiKeysOptions = {
  /** Whether an owner may still use their keys. Without it, call `revokeAll` wherever you lock somebody out. */
  isOwnerActive?(owner: string): boolean | Promise<boolean>
}

type Scopes = { capabilities: string[]; name?: string }

/**
 * What the column `scopes` has: a list of capabilities, or `{ name, capabilities }` for a key with a name. A column for the name would be a
 * migration for every app, also for those that name no key. It is not in the list, because every text in there is a capability. A version
 * that knows no names refuses such a key.
 */
function parseScopes(raw: string): Scopes | null {
  try {
    const parsed = JSON.parse(raw) as unknown
    const isList = Array.isArray(parsed)
    const { name, capabilities } = (isList ? { capabilities: parsed } : parsed) as { name?: unknown; capabilities?: unknown }
    if (!Array.isArray(capabilities) || !capabilities.every((each): each is string => typeof each === 'string')) return null
    if (isList) return { capabilities }
    return typeof name === 'string' ? { capabilities, name } : null
  } catch {
    return null
  }
}

/** Keeps API keys in your Postgres or D1. */
export function dbApiKeys<S extends Record<string, unknown>>(client: PortableQuerier<S>, { isOwnerActive }: ApiKeysOptions = {}): ApiKeys {
  // The queries mean the same on Postgres and D1, so they are written once, with the types of PostgreSQL.
  const db = client as Querier<S>
  return {
    async issue({ owner, name, capabilities, expiresAt = null }) {
      // The key of nobody would belong to everybody who has no ID.
      if (typeof owner !== 'string' || !owner.trim()) throw new TypeError('owner must not be empty')
      if (capabilities.some((each) => typeof each !== 'string' || !each.trim())) throw new TypeError('a capability must not be empty')
      const label = name?.trim()
      if (name !== undefined && (!label || label.length > 100)) throw new TypeError('the name of a key has 1 to 100 characters')
      const [id, prefix, secret] = [crypto.randomUUID(), generateOpaqueToken(9), generateOpaqueToken()]
      await db.insert(apiKeys).values({
        id, prefix, secretHash: await sha256(secret), owner, scopes: JSON.stringify(label ? { name: label, capabilities } : capabilities), createdAt: new Date(), lastUsedAt: null, revokedAt: null, expiresAt,
      })
      return { id, key: `${prefix}.${secret}` }
    },

    async verify(key) {
      // A request can leave it out.
      if (typeof key !== 'string') return null
      const [prefix, secret, more] = key.split('.')
      if (!prefix || !secret || more !== undefined) return null
      const now = new Date()
      const [row] = await db.select().from(apiKeys)
        .where(and(eq(apiKeys.prefix, prefix), isNull(apiKeys.revokedAt))).limit(1)
      if (!row || !(await verifyToken(secret, row.secretHash))) return null
      // Written so that a date that can't be read counts as over. D1 keeps dates as text.
      if (row.expiresAt && !(row.expiresAt > now)) return null
      const capabilities = parseScopes(row.scopes)?.capabilities
      if (!capabilities || (isOwnerActive && (await isOwnerActive(row.owner)) !== true)) return null

      if (now.getTime() - (row.lastUsedAt?.getTime() ?? 0) >= LAST_USED_THROTTLE_MS) {
        try {
          await db.update(apiKeys).set({ lastUsedAt: now }).where(eq(apiKeys.id, row.id))
        } catch {
          // Good to know, and never a reason to refuse a key.
        }
      }
      return { id: row.id, owner: row.owner, capabilities }
    },

    async list({ owner, limit = 100, cursor } = {}) {
      const size = Math.min(Math.max(Math.trunc(limit) || 100, 1), 200)
      const rows = await db.select().from(apiKeys)
        .where(and(isNull(apiKeys.revokedAt), owner === undefined ? undefined : eq(apiKeys.owner, owner), afterRow(apiKeys, cursor)))
        .orderBy(apiKeys.createdAt, apiKeys.id).limit(size + 1)
      const items = rows.slice(0, size).map(({ id, owner, scopes, createdAt, expiresAt, lastUsedAt }) =>
        ({ id, owner, ...(parseScopes(scopes) ?? { capabilities: [] }), createdAt, expiresAt, lastUsedAt }))
      return { items, nextCursor: rows.length > size ? items.at(-1)!.id : null }
    },

    async revoke({ id, owner }) {
      const revoked = await db.update(apiKeys).set({ revokedAt: new Date() })
        .where(and(eq(apiKeys.id, id), eq(apiKeys.owner, owner), isNull(apiKeys.revokedAt))).returning({ id: apiKeys.id })
      return revoked.length > 0
    },

    async revokeAll(owner) {
      await db.update(apiKeys).set({ revokedAt: new Date() }).where(and(eq(apiKeys.owner, owner), isNull(apiKeys.revokedAt)))
    },
  }
}
