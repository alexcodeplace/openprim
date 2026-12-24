import type { PostgresTransaction, Querier, TransactionalDatabase } from '@openprim/db'
import { isD1Client } from '@openprim/db/locking'
import { writeOnce } from '@openprim/db/one-write'
import type { D1Client, PortableQuerier } from '@openprim/db/d1'
import { and, asc, eq, sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core'
import { AlreadyMemberError, LastOwnerError, MemberChangedError, NotAMemberError, NotTheOwnerError, SlugTakenError, TenantNotFoundError, type AfterHandOver, type Membership, type MemberState, type MemberStep, type TenancyStore, type Tenant } from '../index.js'
import { activeIs, countActive, holdTeam } from './hold.js'
import { members, tenants, type TenantSchema } from './schema.js'

export { pushSchema } from './migrate.js'
export { members, tenants, tenantsD1Sql, tenantSchema, type TenantSchema } from './schema.js'

/** What a `Membership` has. */
const membership = { tenantId: members.tenantId, userId: members.userId, roleKey: members.roleKey, status: members.status }

const first = async <T>(rows: PromiseLike<T[]>): Promise<T | null> => (await rows)[0] ?? null

export type DbTenants<S extends Record<string, unknown> = TenantSchema> = TenancyStore & {
  /** The same store, and each of its changes of a member is one step with yours. `createMembers` calls it for you. */
  withStep(step: MemberStep<S>): TenancyStore
}

type Row = typeof members.$inferSelect
type Next = Pick<Row, 'roleKey' | 'status' | 'frozenFrom'>

/**
 * Keeps teams and their members in your Postgres or D1. Whoever creates a team is its first member, with `ownerRole`. The last active
 * member with this role can't be removed, frozen or given another role.
 *
 * On Postgres, give it a transaction of yours, and every change is saved together with yours, or none: `dbTenants(tx)`. Leave the transaction
 * at `read committed`, which is what Postgres does by itself.
 */
export function dbTenants<S extends TenantSchema>(client: TransactionalDatabase<S> | PostgresTransaction<S> | D1Client<S>, { ownerRole = 'owner' }: { ownerRole?: string } = {}): DbTenants<S> {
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

  const isStill = (was?: MemberState) => was && and(eq(members.roleKey, was.roleKey), eq(members.status, was.status))
  /** After a statement that changed nothing: whether there is such a member. Throws when it is not the one that somebody looked at. */
  async function isThere(on: Querier<S>, tenantId: string, userId: string, was?: MemberState): Promise<boolean> {
    const now = await first(on.select(membership).from(members).where(isMember(tenantId, userId)))
    if (was && now && (now.roleKey !== was.roleKey || now.status !== was.status)) throw new MemberChangedError('this member was changed', tenantId, userId)
    return now !== null
  }

  /** Runs a statement after which this member may be no owner any more. Null when there is no such member. */
  const unlessLastOwner = <T>(tenantId: string, userId: string, was: MemberState | undefined, act: (on: Querier<S>, where: SQL) => PromiseLike<T[]>): Promise<T | null> =>
    inTurn(async (on) => {
      // Two owners who leave at the same moment wait for each other, so the second one finds out that they are the last. On D1, the check is a
      // part of the statement.
      if (!isD1Client(client)) await holdTeam(on, tenantId, 'no key update')
      const done = await first(act(on, and(isMember(tenantId, userId), isReplaceable(tenantId, userId), isStill(was))!))
      if (!done && await isThere(on, tenantId, userId, was)) {
        throw new LastOwnerError('the last owner has to stay', tenantId, userId)
      }
      return done
    })

  async function change(tenantId: string, userId: string, set: PgUpdateSetSource<typeof members>, { mayLeaveOwners, was }: { mayLeaveOwners: boolean; was: MemberState | undefined }): Promise<Membership> {
    const update = (on: Querier<S>, where: SQL) => on.update(members).set(set).where(where).returning(membership)
    const changed = mayLeaveOwners ? await unlessLastOwner(tenantId, userId, was, update) : await first(update(db, and(isMember(tenantId, userId), isStill(was))!))
    if (!changed) {
      await isThere(db, tenantId, userId, was)
      throw new NotAMemberError('not a member', tenantId, userId)
    }
    return changed
  }

  function handOver(tenantId: string, from: string, to: string, then: AfterHandOver, step: MemberStep<S> = {}): Promise<void> {
    return writeOnce(client as PortableQuerier<S>, {}, async (reader) => {
      const on = reader as unknown as Querier<S>
      if (!isD1Client(client)) await holdTeam(on, tenantId, 'no key update')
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
          ...await step.alsoSave?.(on, { ...next, roleKey: ownerRole }) ?? [],
        ],
        result: undefined,
      }
    })
  }

  /**
   * Changes one member in one step with what the app adds. `plan` says what becomes of the member: null is nobody, and the same as now saves
   * nothing. It gives the member as they are then.
   */
  function changeInStep(tenantId: string, userId: string, { beforeJoin, alsoSave }: MemberStep<S>, plan: (now: Row | null) => Next | null): Promise<Membership | null> {
    const isOwner = (each: Next | null) => each?.status === 'active' && each.roleKey === ownerRole
    return writeOnce(client as PortableQuerier<S>, {}, async (reader) => {
      const on = reader as unknown as PostgresTransaction<S>
      // Nobody is added in the meantime either, so the number of members stays what it is.
      if (!isD1Client(client)) await holdTeam(on, tenantId, 'update')
      const now = await first(on.select().from(members).where(isMember(tenantId, userId)))
      const next = plan(now)
      const show = ({ roleKey, status }: Next): Membership => ({ tenantId, userId, roleKey, status })
      if (now === next || (now && next && now.roleKey === next.roleKey && now.status === next.status)) return { checks: [], writes: [], result: now && show(now) }

      const checks = [now
        ? sql`exists (select 1 from ${members} where tenant_id = ${tenantId} and user_id = ${userId} and role_key = ${now.roleKey} and status = ${now.status} and coalesce(frozen_from, '') = ${now.frozenFrom ?? ''})`
        : sql`not exists (select 1 from ${members} where tenant_id = ${tenantId} and user_id = ${userId})`]
      if (!now) {
        if (!await first(on.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, tenantId)))) throw new TenantNotFoundError('tenant not found', tenantId)
        checks.push(sql`exists (select 1 from ${tenants} where id = ${tenantId})`)
      }
      if (isOwner(now) && !isOwner(next)) {
        const another = sql`exists (select 1 from ${members} where tenant_id = ${tenantId} and user_id <> ${userId} and role_key = ${ownerRole} and status = 'active')`
        if (!await first(on.select({ id: tenants.id }).from(tenants).where(and(eq(tenants.id, tenantId), another)))) throw new LastOwnerError('the last owner has to stay', tenantId, userId)
        checks.push(another)
      }
      if (beforeJoin && next?.status === 'active' && now?.status !== 'active') {
        const active = await countActive(on, tenantId)
        await beforeJoin(on, { tenantId, userId, roleKey: next.roleKey, members: active })
        checks.push(activeIs(tenantId, active))
      }
      const write: SQLWrapper = !next ? on.delete(members).where(isMember(tenantId, userId))
        : now ? on.update(members).set(next).where(isMember(tenantId, userId))
          : on.insert(members).values({ tenantId, userId, ...next })
      return { checks, writes: [write, ...await alsoSave?.(on, show(next ?? now!)) ?? []], result: next && show(next) }
    })
  }

  const withStep = (step: MemberStep<S>): TenancyStore => {
    /** A member who is there, and still what somebody looked at. */
    const change = async (tenantId: string, userId: string, was: Partial<MemberState> | undefined, next: (now: Row) => Next | null) => changeInStep(tenantId, userId, step, (now) => {
      if (!now) throw new NotAMemberError('not a member', tenantId, userId)
      if (was && (now.roleKey !== (was.roleKey ?? now.roleKey) || now.status !== (was.status ?? now.status))) throw new MemberChangedError('this member was changed', tenantId, userId)
      return next(now)
    })
    return {
      ...store,
      addMember: async ({ tenantId, userId, roleKey, status }) => (await changeInStep(tenantId, userId, step, (now) => {
        if (now) throw new AlreadyMemberError('already a member', tenantId, userId)
        return { roleKey, status, frozenFrom: null }
      }))!,
      async removeMember(tenantId, userId, was) {
        await changeInStep(tenantId, userId, step, (now) => {
          if (now && was && (now.roleKey !== was.roleKey || now.status !== was.status)) throw new MemberChangedError('this member was changed', tenantId, userId)
          return null
        })
      },
      setMemberRole: async (tenantId, userId, roleKey, was) => (await change(tenantId, userId, was, ({ status, frozenFrom }) => ({ roleKey, status, frozenFrom })))!,
      freezeMember: async (tenantId, userId, was) => (await change(tenantId, userId, was, (now) =>
        now.status === 'frozen' ? now : { roleKey: now.roleKey, status: 'frozen', frozenFrom: now.status }))!,
      activateMember: async (tenantId, userId, from, was) => (await change(tenantId, userId, was && { roleKey: was.roleKey }, (now) =>
        now.status !== from ? now : { roleKey: now.roleKey, status: (from === 'frozen' && now.frozenFrom) || 'active', frozenFrom: null }))!,
      handOver: (tenantId, from, to, then) => handOver(tenantId, from, to, then, step),
    }
  }

  const store: TenancyStore = {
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
    async removeMember(tenantId, userId, was) {
      await unlessLastOwner(tenantId, userId, was, (on, where) => on.delete(members).where(where).returning(membership))
    },
    setMemberRole: (tenantId, userId, roleKey, was) => change(tenantId, userId, { roleKey }, { mayLeaveOwners: roleKey !== ownerRole, was }),
    freezeMember: (tenantId, userId, was) => change(tenantId, userId, {
      status: 'frozen',
      // Both read the row as it was. Whoever is frozen already keeps what they had.
      frozenFrom: sql`case when ${members.status} = 'frozen' then ${members.frozenFrom} else ${members.status} end`,
    }, { mayLeaveOwners: true, was }),
    async activateMember(tenantId, userId, from, was) {
      // The status is part of the statement, so somebody who is frozen at this moment stays frozen.
      const status = from === 'frozen' ? sql`coalesce(${members.frozenFrom}, 'active')` : 'active'
      const activated = await first(db.update(members).set({ status, frozenFrom: null })
        .where(and(isMember(tenantId, userId), eq(members.status, from), was && eq(members.roleKey, was.roleKey))).returning(membership))
      const member = activated ?? await first(db.select(membership).from(members).where(isMember(tenantId, userId)))
      if (!member) throw new NotAMemberError('not a member', tenantId, userId)
      if (!activated && was && member.roleKey !== was.roleKey) throw new MemberChangedError('this member was changed', tenantId, userId)
      return member
    },
    listMembers: async (tenantId) => db.select(membership).from(members).where(eq(members.tenantId, tenantId)).orderBy(members.userId),
    getMembership: (tenantId, userId) => first(db.select(membership).from(members).where(isMember(tenantId, userId))),
    listTeamsOf: async (userId) => db.select({ id: tenants.id, slug: tenants.slug, name: tenants.name, ownerId: tenants.ownerId, roleKey: members.roleKey })
      .from(members).innerJoin(tenants, eq(tenants.id, members.tenantId))
      .where(and(eq(members.userId, userId), eq(members.status, 'active'), eq(tenants.status, 'active'))).orderBy(asc(tenants.name), asc(tenants.id)),
    handOver: (tenantId, from, to, then) => handOver(tenantId, from, to, then),
  }
  return { ...store, withStep }
}
