import type { PostgresTransaction, Querier, TransactionalDatabase } from '@openprim/db'
import { isD1Client } from '@openprim/db/locking'
import { writeOnce } from '@openprim/db/one-write'
import type { D1Client, PortableQuerier } from '@openprim/db/d1'
import { and, asc, eq, sql, type SQL } from 'drizzle-orm'
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core'
import { AlreadyMemberError, LastOwnerError, NotAMemberError, NotTheOwnerError, SlugTakenError, TenantNotFoundError, type Membership, type TenancyStore, type Tenant } from '../index.js'
import { members, tenants, type TenantSchema } from './schema.js'

export { pushSchema } from './migrate.js'
export { members, tenants, tenantsD1Sql, tenantSchema, type TenantSchema } from './schema.js'

/** What a `Membership` has. */
const membership = { tenantId: members.tenantId, userId: members.userId, roleKey: members.roleKey, status: members.status }

const first = async <T>(rows: PromiseLike<T[]>): Promise<T | null> => (await rows)[0] ?? null

/**
 * Keeps teams and their members in your Postgres or D1. Whoever creates a team is its first member, with `ownerRole`. The last active
 * member with this role can't be removed, frozen or given another role.
 *
 * On Postgres, give it a transaction of yours, and every change is saved together with yours, or none: `dbTenants(tx)`. Leave the transaction
 * at `read committed`, which is what Postgres does by itself.
 */
export function dbTenants<S extends TenantSchema>(client: TransactionalDatabase<S> | PostgresTransaction<S> | D1Client<S>, { ownerRole = 'owner' }: { ownerRole?: string } = {}): TenancyStore {
  // The queries mean the same on both databases, so they are written once, with the types of PostgreSQL.
  const db = client as TransactionalDatabase<S>
  const isMember = (tenantId: string, userId: string) => and(eq(members.tenantId, tenantId), eq(members.userId, userId))!
  /** This member is no active owner, or there is another one. */
  const isReplaceable = (tenantId: string, userId: string) => sql`(${members.roleKey} <> ${ownerRole} or ${members.status} <> 'active' or exists (
    select 1 from ${members} as other
    where other.tenant_id = ${tenantId} and other.user_id <> ${userId} and other.role_key = ${ownerRole} and other.status = 'active'))`

  /** Whoever waited for somebody else sees what they did, also in a database that is set to another level. D1 runs one statement at a time. */
  const inTurn = <T>(work: (on: Querier<S>) => Promise<T>): Promise<T> =>
    isD1Client(client) ? work(db) : db.transaction(work, { isolationLevel: 'read committed' })

  /**
   * Two owners who leave at the same moment wait for each other here, so the second one finds out that they are the last. In a transaction of
   * the app at `repeatable read`, the second one would not see it. At `serializable`, Postgres stops one of them.
   */
  async function waitForOthers(on: Querier<S>, tenantId: string): Promise<void> {
    const [team] = await on.select({ level: sql<string>`current_setting('transaction_isolation')` }).from(tenants).where(eq(tenants.id, tenantId)).for('no key update')
    if (team?.level === 'repeatable read') throw new TypeError('a change of members needs a transaction at read committed, and yours is at repeatable read')
  }

  /** Runs a statement after which this member may be no owner any more. Null when there is no such member. */
  const unlessLastOwner = <T>(tenantId: string, userId: string, act: (on: Querier<S>, where: SQL) => PromiseLike<T[]>): Promise<T | null> =>
    inTurn(async (on) => {
      // On D1, the check is a part of the statement.
      if (!isD1Client(client)) await waitForOthers(on, tenantId)
      const done = await first(act(on, and(isMember(tenantId, userId), isReplaceable(tenantId, userId))!))
      if (!done && await first(on.select(membership).from(members).where(isMember(tenantId, userId)))) {
        throw new LastOwnerError('the last owner has to stay', tenantId, userId)
      }
      return done
    })

  async function change(tenantId: string, userId: string, set: PgUpdateSetSource<typeof members>, { mayLeaveOwners }: { mayLeaveOwners: boolean }): Promise<Membership> {
    const update = (on: Querier<S>, where: SQL) => on.update(members).set(set).where(where).returning(membership)
    const changed = mayLeaveOwners ? await unlessLastOwner(tenantId, userId, update) : await first(update(db, isMember(tenantId, userId)))
    if (!changed) throw new NotAMemberError('not a member', tenantId, userId)
    return changed
  }

  return {
    async createTenant({ slug, name, ownerId, status = 'active' }) {
      // The owner becomes a member with rights, so a visitor without a user ID must never be the same person.
      if (!ownerId?.trim()) throw new TypeError('ownerId must not be empty')
      const tenant: Tenant = { id: crypto.randomUUID(), slug, name, status, ownerId, createdAt: new Date() }
      const save = (on: Querier<S>) => on.insert(tenants).values(tenant).onConflictDoNothing({ target: tenants.slug }).returning({ id: tenants.id })
      // Adds nobody when the slug was taken, because then there is no team with this ID.
      const saveOwner = sql`insert into ${members} (tenant_id, user_id, role_key, status)
        select id, owner_id, cast(${ownerRole} as text), 'active' from ${tenants} where id = ${tenant.id}`
      // The team and its owner are saved together, or not at all.
      const [saved] = isD1Client(client)
        ? await client.batch([client.prepare(save(db)), client.prepare(saveOwner)])
        : await db.transaction(async (tx) => [await save(tx), await tx.execute(saveOwner)] as const)
      if (saved.length === 0) throw new SlugTakenError('this slug is taken', slug)
      return tenant
    },
    getTenant: (tenantId) => first(db.select().from(tenants).where(eq(tenants.id, tenantId))),
    getTenantBySlug: (slug) => first(db.select().from(tenants).where(eq(tenants.slug, slug))),
    async suspendTenant(tenantId) {
      const tenant = await first(db.update(tenants).set({ status: 'suspended' }).where(eq(tenants.id, tenantId)).returning())
      if (!tenant) throw new TenantNotFoundError('tenant not found', tenantId)
      return tenant
    },
    addMember: ({ tenantId, userId, roleKey, status }) => inTurn(async (on) => {
      // Finds the team and adds the member in one statement, so that nobody is added to a team that is deleted at this moment.
      const [added] = await on.execute(sql`insert into ${members} (tenant_id, user_id, role_key, status)
        select id, cast(${userId} as text), cast(${roleKey} as text), cast(${status} as text) from ${tenants}
        where id = ${tenantId} ${sql.raw(isD1Client(client) ? '' : 'for key share')}
        on conflict do nothing returning user_id`)
      if (added) return { tenantId, userId, roleKey, status }
      const tenant = await first(on.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)))
      throw tenant ? new AlreadyMemberError('already a member', tenantId, userId) : new TenantNotFoundError('tenant not found', tenantId)
    }),
    async removeMember(tenantId, userId) {
      await unlessLastOwner(tenantId, userId, (on, where) => on.delete(members).where(where).returning(membership))
    },
    setMemberRole: (tenantId, userId, roleKey) => change(tenantId, userId, { roleKey }, { mayLeaveOwners: roleKey !== ownerRole }),
    freezeMember: (tenantId, userId) => change(tenantId, userId, {
      status: 'frozen',
      // Both read the row as it was. Whoever is frozen already keeps what they had.
      frozenFrom: sql`case when ${members.status} = 'frozen' then ${members.frozenFrom} else ${members.status} end`,
    }, { mayLeaveOwners: true }),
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
    listTeamsOf: async (userId) => db.select({ id: tenants.id, slug: tenants.slug, name: tenants.name, ownerId: tenants.ownerId, roleKey: members.roleKey })
      .from(members).innerJoin(tenants, eq(tenants.id, members.tenantId))
      .where(and(eq(members.userId, userId), eq(members.status, 'active'), eq(tenants.status, 'active'))).orderBy(asc(tenants.name), asc(tenants.id)),
    handOver: (tenantId, from, to, then) => writeOnce(client as PortableQuerier<S>, {}, async (reader) => {
      const on = reader as unknown as Querier<S>
      if (!isD1Client(client)) await waitForOthers(on, tenantId)
      const [owner, next] = [await first(on.select(membership).from(members).where(isMember(tenantId, from))), await first(on.select(membership).from(members).where(isMember(tenantId, to)))]
      if (owner?.status !== 'active' || owner.roleKey !== ownerRole) throw new NotTheOwnerError('not an owner of this team', tenantId, from)
      if (from === to || next?.status !== 'active') throw new NotAMemberError('not an active member', tenantId, to)
      const is = (userId: string, more = sql`true`) => sql`exists (select 1 from ${members} where tenant_id = ${tenantId} and user_id = ${userId} and status = 'active' and ${more})`
      return {
        checks: [is(from, sql`role_key = ${ownerRole}`), is(to)],
        writes: [
          on.update(members).set({ roleKey: ownerRole }).where(isMember(tenantId, to)),
          'leave' in then ? on.delete(members).where(isMember(tenantId, from)) : on.update(members).set({ roleKey: then.roleKey }).where(isMember(tenantId, from)),
          on.update(tenants).set({ ownerId: to }).where(eq(tenants.id, tenantId)),
        ],
        result: undefined,
      }
    }),
  }
}
