import type { TransactionalDatabase } from '@openprim/db'
import { and, eq } from 'drizzle-orm'
import { AlreadyMemberError, NotAMemberError, SlugTakenError, TenantNotFoundError, type Membership, type TenancyStore } from '../index.js'
import { members, tenants, type TenantSchema } from './schema.js'

export { pushSchema } from './migrate.js'
export { members, tenants, tenantSchema, type TenantSchema } from './schema.js'

const first = async <T>(rows: PromiseLike<T[]>): Promise<T | null> => (await rows)[0] ?? null

/** Keeps teams and their members in your Postgres. Whoever creates a team is its first member, with `ownerRole`. */
export function dbTenants<S extends TenantSchema>(db: TransactionalDatabase<S>, { ownerRole = 'owner' }: { ownerRole?: string } = {}): TenancyStore {
  const isMember = (tenantId: string, userId: string) => and(eq(members.tenantId, tenantId), eq(members.userId, userId))
  const change = async (tenantId: string, userId: string, set: Partial<Pick<Membership, 'roleKey' | 'status'>>) => {
    const changed = await first(db.update(members).set(set).where(isMember(tenantId, userId)).returning())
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
        const added = await first(tx.insert(members).values({ tenantId, userId, roleKey, status }).onConflictDoNothing().returning())
        if (!added) throw new AlreadyMemberError('already a member', tenantId, userId)
        return added
      })
    },
    async removeMember(tenantId, userId) {
      await db.delete(members).where(isMember(tenantId, userId))
    },
    setMemberRole: (tenantId, userId, roleKey) => change(tenantId, userId, { roleKey }),
    freezeMember: (tenantId, userId) => change(tenantId, userId, { status: 'frozen' }),
    listMembers: async (tenantId) => db.select().from(members).where(eq(members.tenantId, tenantId)).orderBy(members.userId),
    getMembership: (tenantId, userId) => first(db.select().from(members).where(isMember(tenantId, userId))),
  }
}
