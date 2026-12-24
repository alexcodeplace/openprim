import { and, eq, gt, isNull, or } from 'drizzle-orm'
import type { Querier, Schema } from '@openprim/db'
import { supportsPostgresTransactions } from '@openprim/db/locking'
import { EntitlementExpiryError, EntitlementFeatureError, EntitlementTierError } from './errors.js'
import { entitlementTierGrants, entitlements } from './schema.js'
import type {
  EntitlementClock,
  EntitlementDatabase,
  EntitlementQuerier,
  EntitlementSubject,
  EntitlementsSchema,
  EntitlementsService,
  TierRef,
} from './types.js'

function resolveNow(db: unknown): Date {
  if (
    typeof db === 'object' &&
    db !== null &&
    '__entitlementsNow' in db &&
    typeof (db as { __entitlementsNow?: unknown }).__entitlementsNow === 'function'
  ) {
    return (db as { __entitlementsNow: () => Date }).__entitlementsNow()
  }

  return new Date()
}

function isLive(expiresAt: Date | null, now: Date): boolean {
  return expiresAt === null || expiresAt > now
}

function accountFromSubject(subject: EntitlementSubject): string {
  if (typeof subject === 'string' && subject.trim() !== '') {
    return subject
  }
  if (typeof subject === 'object' && subject !== null && typeof subject.account === 'string') {
    const account = subject.account.trim()
    if (account !== '') {
      return account
    }
  }
  throw new EntitlementFeatureError('subject', 'account')
}

async function activeGrant<S extends Schema>(
  db: EntitlementQuerier<S>,
  account: string,
  capability: string,
  now: Date,
) {
  const [row] = await db
    .select()
    .from(entitlements)
    .where(and(eq(entitlements.account, account), eq(entitlements.capability, capability)))
    .limit(1)

  if (!row || !isLive(row.expiresAt, now)) {
    return undefined
  }

  return row
}

async function requireTierGrant<S extends Schema>(
  db: EntitlementQuerier<S>,
  input: TierRef,
): Promise<void> {
  const [grant] = await db
    .select({ capability: entitlementTierGrants.capability })
    .from(entitlementTierGrants)
    .where(
      and(
        eq(entitlementTierGrants.capability, input.capability),
        eq(entitlementTierGrants.tier, input.tier),
      ),
    )
    .limit(1)

  if (!grant) {
    throw new EntitlementTierError(input.tier)
  }
}

/** Takes the one client of your app, or a transaction of it, whatever other tables they know. */
export function createEntitlements<S extends EntitlementsSchema>(input: { db: Querier<S> & EntitlementClock }): EntitlementsService
export function createEntitlements<S extends Schema>(input: { db: EntitlementDatabase<S> }): EntitlementsService
export function createEntitlements<S extends Schema>(input: { db: unknown }): EntitlementsService {
  // A client without transactions fits the first signature: only `setTier` would use one, and it looks first.
  const db = input.db as EntitlementDatabase<S>

  return {
    async can(subject, capability) {
      const row = await activeGrant(db, accountFromSubject(subject), capability, resolveNow(db))
      return row !== undefined
    },

    async quota(subject, key) {
      const account = accountFromSubject(subject)
      const row = await activeGrant(db, account, `plugin:${key.split(':', 1)[0]}`, resolveNow(db))
      if (!row) {
        return 0
      }

      const [grant] = await db
        .select({ quotaValue: entitlementTierGrants.quotaValue })
        .from(entitlementTierGrants)
        .where(
          and(
            eq(entitlementTierGrants.capability, row.capability),
            eq(entitlementTierGrants.tier, row.tier),
            eq(entitlementTierGrants.quotaKey, key),
          ),
        )
        .limit(1)

      if (!grant || grant.quotaValue === null) {
        return 0
      }

      return grant.quotaValue
    },

    async revoke(subject, capability) {
      const account = accountFromSubject(subject)
      if (typeof capability !== 'string' || capability.trim() === '') throw new EntitlementFeatureError('revoke', 'capability')
      const now = resolveNow(db)
      if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new EntitlementExpiryError()
      await db.update(entitlements).set({ expiresAt: now }).where(and(
        eq(entitlements.account, account), eq(entitlements.capability, capability),
        or(isNull(entitlements.expiresAt), gt(entitlements.expiresAt, now)),
      ))
    },

    async setTier(subject, tierRef, options) {
      const expiresAt = options?.expiresAt ?? null
      if (expiresAt !== null && (!(expiresAt instanceof Date) || !Number.isFinite(expiresAt.getTime()))) throw new EntitlementExpiryError()
      const account = accountFromSubject(subject)
      await requireTierGrant(db, tierRef)

      const save = async (on: EntitlementQuerier<S>): Promise<void> => {
        await on
          .insert(entitlements)
          .values({
            account,
            capability: tierRef.capability,
            tier: tierRef.tier,
            grantedAt: resolveNow(db),
            expiresAt,
          })
          .onConflictDoUpdate({
            target: [entitlements.account, entitlements.capability],
            set: {
              tier: tierRef.tier,
              expiresAt,
            },
          })
      }
      // One statement, so a client without transactions can do it, too.
      const inTransaction: boolean = supportsPostgresTransactions<S & EntitlementsSchema>(db)
      await (inTransaction ? db.transaction((tx) => save(tx)) : save(db))
    },
  }
}

export {
  EntitlementExpiryError,
  isEntitlementExpiryError,
  EntitlementFeatureError,
  EntitlementTierError,
  isEntitlementError,
  isEntitlementFeatureError,
  isEntitlementTierError,
} from './errors.js'
export { pushSchema } from './migrate.js'
export { entitlementTierGrants, entitlements, entitlementsSchema } from './schema.js'
export type { EntitlementError } from './errors.js'
export type {
  EntitlementGrantOptions,
  EntitlementClock,
  EntitlementDatabase,
  EntitlementGrant,
  EntitlementQuerier,
  EntitlementSubject,
  EntitlementTierGrant,
  EntitlementsSchema,
  EntitlementsService,
  TierRef,
} from './types.js'
