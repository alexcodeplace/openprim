import type { PostgresTransaction, Querier, TransactionalDatabase } from '@openprim/db'
import { and, eq, sql } from 'drizzle-orm'
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core'
import { AlreadyMemberError, LastOwnerError, NotAMemberError, SlugTakenError, TenantNotFoundError, type Membership, type TenancyStore } from '../index.js'
import { members, tenants, type TenantSchema } from './schema.js'

export { pushSchema } from './migrate.js'
export { members, tenants, tenantSchema, type TenantSchema } from './schema.js'

/** What a `Membership` has. */
const membership = { tenantId: members.tenantId, userId: members.userId, roleKey: members.roleKey, status: members.status }

const first = async <T>(rows: PromiseLike<T[]>): Promise<T | null> => (await rows)[0] ?? null

/**
 * Keeps teams and their members in your Postgres. Whoever creates a team is its first member, with `ownerRole`. The last active
 * member with this role can't be removed, frozen or given another role.
 */
export function dbTenants<S extends TenantSchema>(db: TransactionalDatabase<S>, { ownerRole = 'owner' }: { ownerRole?: string } = {}): TenancyStore {
  const isMember = (tenantId: string, userId: string) => and(eq(members.tenantId, tenantId), eq(members.userId, userId))
  /** Does something after which this user may be no owner any more. */
  const withoutOwner = <T>(tenantId: string, userId: string, act: (tx: PostgresTransaction<S>) => Promise<T>) => db.transaction(async (tx) => {
    // Two owners who leave at the same moment wait for each other here, so the second one finds out that they are the last.
    await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for('no key update')
    const owners = await tx.select({ userId: members.userId }).from(members)
      .where(and(eq(members.tenantId, tenantId), eq(members.roleKey, ownerRole), eq(members.status, 'active')))
    if (owners.length === 1 && owners[0]?.userId === userId) throw new LastOwnerError('the last owner has to stay', tenantId, userId)
    return act(tx)
    // Whoever waited has to see what the other one did, also in a database that is set to another level.
  }, { isolationLevel: 'read committed' })
  const change = async (on: Querier<S>, tenantId: string, userId: string, set: PgUpdateSetSource<typeof members>): Promise<Membership> => {
    const changed = await first(on.update(members).set(set).where(isMember(tenantId, userId)).returning(membership))
    if (!changed) throw new NotAMemberError('not a member', tenantId, userId)
    return changed
  }

  return {
    async createTenant({ slug, name, ownerId, status = 'active' }) {
      // The owner becomes a member with rights, so a visitor without a user ID must never be the same person.
      if (!ownerId?.trim()) throw new TypeError('ownerId must not be empty')
      // The team and its owner are saved together, or not at all.
      return db.transaction(async (tx) => {
        const tenant = await first(tx.insert(tenants).values({ slug, name, ownerId, status }).onConflictDoNothing({ target: tenants.slug }).returning())
        if (!tenant) throw new SlugTakenError('this slug is taken', slug)
        await tx.insert(members).values({ tenantId: tenant.id, userId: ownerId, roleKey: ownerRole, status: 'active' })
        return tenant
      })
    },
    getTenant: (tenantId) => first(db.select().from(tenants).where(eq(tenants.id, tenantId))),
    getTenantBySlug: (slug) => first(db.select().from(tenants).where(eq(tenants.slug, slug))),
    async suspendTenant(tenantId) {
      const tenant = await first(db.update(tenants).set({ status: 'suspended' }).where(eq(tenants.id, tenantId)).returning())
      if (!tenant) throw new TenantNotFoundError('tenant not found', tenantId)
      return tenant
    },
    async addMember({ tenantId, userId, roleKey, status }) {
      return db.transaction(async (tx) => {
        // Holds on to the team, so that it can't be deleted in between.
        const tenant = await first(tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)).for('key share'))
        if (!tenant) throw new TenantNotFoundError('tenant not found', tenantId)
        const added = await first(tx.insert(members).values({ tenantId, userId, roleKey, status }).onConflictDoNothing().returning(membership))
        if (!added) throw new AlreadyMemberError('already a member', tenantId, userId)
        return added
      })
    },
    async removeMember(tenantId, userId) {
      await withoutOwner(tenantId, userId, (tx) => tx.delete(members).where(isMember(tenantId, userId)))
    },
    setMemberRole: (tenantId, userId, roleKey) => roleKey === ownerRole
      ? change(db, tenantId, userId, { roleKey })
      : withoutOwner(tenantId, userId, (tx) => change(tx, tenantId, userId, { roleKey })),
    freezeMember: (tenantId, userId) => withoutOwner(tenantId, userId, (tx) => change(tx, tenantId, userId, {
      status: 'frozen',
      // Both read the row as it was. Whoever is frozen already keeps what they had.
      frozenFrom: sql`case when ${members.status} = 'frozen' then ${members.frozenFrom} else ${members.status} end`,
    })),
    async activateMember(tenantId, userId, from) {
      // The status is part of the statement, so somebody who is frozen at this moment stays frozen.
      const status = from === 'frozen' ? sql`coalesce(${members.frozenFrom}, 'active')` : 'active'
      const activated = await first(db.update(members).set({ status, frozenFrom: null })
        .where(and(isMember(tenantId, userId), eq(members.status, from))).returning(membership))
      const member = activated ?? await first(db.select(membership).from(members).where(isMember(tenantId, userId)))
      if (!member) throw new NotAMemberError('not a member', tenantId, userId)
      return member
    },
    listMembers: async (tenantId) => db.select(membership).from(members).where(eq(members.tenantId, tenantId)).orderBy(members.userId),
    getMembership: (tenantId, userId) => first(db.select(membership).from(members).where(isMember(tenantId, userId))),
  }
}
