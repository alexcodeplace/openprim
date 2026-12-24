/** @openprim/tenancy core — contract seam over injected RBAC + isolation adapters. */

import type {
  PostgresTransaction,
  Querier,
  Transaction,
  TransactionalDatabase,
} from '@openprim/db'
import type { PortableQuerier } from '@openprim/db/d1'
import type { InferInsertModel, SQL, SQLWrapper, Table } from 'drizzle-orm'
import { rolesOf } from './roles.js'

export type TenantStatus = 'active' | 'suspended' | 'pending'
export type MembershipStatus = 'active' | 'frozen' | 'pending_approval'

export type Tenant = {
  id: string
  slug: string
  name: string
  status: TenantStatus
  ownerId: string
  createdAt: Date
}

export type Membership = {
  tenantId: string
  userId: string
  roleKey: string
  status: MembershipStatus
}

/** What a member was when somebody looked whether they may be changed. */
export type MemberState = Pick<Membership, 'roleKey' | 'status'>

/** Somebody who is about to become an active member. */
export type Joining = {
  tenantId: string
  userId: string
  roleKey: string
  /** How many active members the team has without them. Nobody else gets in until they are saved, so two can't take the last seat. */
  members: number
}

/**
 * Refuses by throwing, and your visitor gets your error: `(tx, { tenantId, members }) => plans.assertRoom(tx, tenantId, 'seats', async () => members)`.
 * It runs in the transaction that saves the member, so ask the database with `tx` and with nothing else. It can run more than once. On D1, which has no
 * transactions, `tx` is your client.
 */
export type BeforeJoin<S extends Record<string, unknown>> = (tx: PostgresTransaction<S>, joining: Joining) => unknown

/** What belongs to the change of a member, and is saved together with it or not at all. */
export interface MemberStep<S extends Record<string, unknown>> {
  beforeJoin?: BeforeJoin<S> | undefined
  /** Gives queries that have not run yet. `member` is as they are after the change, or as they were when they are removed. */
  alsoSave?: ((db: PortableQuerier<S>, member: Membership) => readonly SQLWrapper[] | Promise<readonly SQLWrapper[]>) | undefined
}

/** A team that somebody is in. */
export type TeamOfUser = Pick<Tenant, 'id' | 'slug' | 'name' | 'ownerId'> & {
  /** What they are in this team. */
  roleKey: string
}

/** What becomes of an owner who hands the team over: another role, or they leave. */
export type AfterHandOver = { roleKey: string } | { leave: true }

export type CreateTenantInput = {
  slug: string
  name: string
  ownerId: string
  status?: TenantStatus
}

export type TenancyStore = {
  /** Saves the team together with its owner as an active member. Nobody can use a team without members. */
  createTenant(input: CreateTenantInput): Promise<Tenant>
  getTenant(tenantId: string): Promise<Tenant | null>
  getTenantBySlug(slug: string): Promise<Tenant | null>
  suspendTenant(tenantId: string): Promise<Tenant>
  addMember(membership: Membership): Promise<Membership>
  /** With `was`, here and below: only while the member is still that. Otherwise it changes nothing and throws `MemberChangedError`. */
  removeMember(tenantId: string, userId: string, was?: MemberState): Promise<void>
  setMemberRole(tenantId: string, userId: string, roleKey: string, was?: MemberState): Promise<Membership>
  /** Remembers the status that the member had, for `activateMember`. Freezing somebody twice changes nothing. */
  freezeMember(tenantId: string, userId: string, was?: MemberState): Promise<Membership>
  /**
   * Changes a member who has the status `from` at this moment, and leaves everybody else as they are. An invited one becomes active. A
   * frozen one gets back the status from before, so whoever was only invited still has to be approved. Returns the member as they are
   * then. Without it, `approveMember` and `unfreezeMember` throw. Of `was`, only the role counts here.
   */
  activateMember?(tenantId: string, userId: string, from: 'pending_approval' | 'frozen', was?: Pick<MemberState, 'roleKey'>): Promise<Membership>
  listMembers(tenantId: string): Promise<Membership[]>
  getMembership(tenantId: string, userId: string): Promise<Membership | null>
  /** The active teams in which this user is an active member, by name. Without it, `teamsOf` of `@openprim/tenancy/members` throws. */
  listTeamsOf?(userId: string): Promise<TeamOfUser[]>
  /**
   * Makes an active member the owner instead of an owner, in one step: the team never has none in between. Throws `NotTheOwnerError` when
   * `from` is no active owner, and `NotAMemberError` when `to` is no active member. Without it, `handOver` of
   * `@openprim/tenancy/members` throws.
   */
  handOver?(tenantId: string, from: string, to: string, then: AfterHandOver): Promise<void>
}

export type RunInTenantFn<S extends Record<string, unknown> = Record<string, never>> = <
  T,
>(
  db: TransactionalDatabase<S>,
  tenantId: string,
  fn: (scoped: Transaction<S>) => Promise<T>,
  opts?: { gucName?: string; role?: string },
) => Promise<T>

export type ScopedSelectBuilder = {
  from(table: Table, ...rest: unknown[]): unknown
}

type SnakeToCamel<S extends string> = S extends `${infer Head}_${infer Tail}`
  ? `${Head}${Capitalize<SnakeToCamel<Tail>>}`
  : S

export type ScopedTenantOmitKeys<T extends Table, C extends string> = Extract<
  keyof InferInsertModel<T>,
  C | SnakeToCamel<C>
>

export type ScopedInsertValues<T extends Table, C extends string> = Omit<
  InferInsertModel<T>,
  ScopedTenantOmitKeys<T, C>
>

export type ScopedInsertBuilder<TTable extends Table = Table, C extends string = never> = {
  values(
    values: ScopedInsertValues<TTable, C> | ScopedInsertValues<TTable, C>[],
  ): unknown
}

export type ScopedUpdateBuilder<TTable extends Table = Table, C extends string = never> = {
  set(patch: Partial<ScopedInsertValues<TTable, C>>): unknown
}

export type ScopedQuerier<
  S extends Record<string, unknown> = Record<string, never>,
  C extends string = never,
> = {
  select: (...args: unknown[]) => ScopedSelectBuilder
  selectDistinct: (...args: unknown[]) => ScopedSelectBuilder
  selectDistinctOn: (...args: unknown[]) => ScopedSelectBuilder
  insert: <TTable extends Table>(table: TTable) => ScopedInsertBuilder<TTable, C>
  update: <TTable extends Table>(table: TTable) => ScopedUpdateBuilder<TTable, C>
  delete: <TTable extends Table>(table: TTable) => { where: (condition?: SQL) => unknown }
}

export type IsolationAdapter<
  S extends Record<string, unknown> = Record<string, never>,
  C extends string = never,
> = {
  scopeQuerier(q: Querier<S>, tenantId: string): ScopedQuerier<S, C>
}

export type RbacResolveInput = {
  userId: string
  tenantId: string
  roleKey: string
}

export type RbacAdapter = {
  resolveCapabilities(input: RbacResolveInput): Promise<string[]>
}

export class TenancyError extends Error {}

export class TenantNotFoundError extends TenancyError {
  get publicError() { return { code: 'TENANT_NOT_FOUND', status: 404 } }
  override readonly name = 'TenantNotFoundError'
  constructor(
    message: string,
    readonly tenantId: string,
  ) {
    super(message)
  }
}

export class NotAMemberError extends TenancyError {
  get publicError() { return { code: 'NOT_A_MEMBER', status: 404 } }
  override readonly name = 'NotAMemberError'
  constructor(
    message: string,
    readonly tenantId: string,
    readonly userId: string,
  ) {
    super(message)
  }
}

/** This user is in the team already. Change the role with `setMemberRole`. */
export class AlreadyMemberError extends TenancyError {
  get publicError() { return { code: 'ALREADY_MEMBER', status: 409 } }
  override readonly name = 'AlreadyMemberError'
  constructor(
    message: string,
    readonly tenantId: string,
    readonly userId: string,
  ) {
    super(message)
  }
}

/** This user is the only active owner of the team. Make somebody else an owner first. */
export class LastOwnerError extends TenancyError {
  get publicError() { return { code: 'LAST_OWNER', status: 409 } }
  override readonly name = 'LastOwnerError'
  constructor(
    message: string,
    readonly tenantId: string,
    readonly userId: string,
  ) {
    super(message)
  }
}

/** Somebody else changed this member at the same moment. Look at them again, and then decide. */
export class MemberChangedError extends TenancyError {
  get publicError() { return { code: 'MEMBER_CHANGED', status: 409 } }
  override readonly name = 'MemberChangedError'
  constructor(
    message: string,
    readonly tenantId: string,
    readonly userId: string,
  ) {
    super(message)
  }
}

/** Only an owner can hand a team over. */
export class NotTheOwnerError extends TenancyError {
  get publicError() { return { code: 'NOT_THE_OWNER', status: 403 } }
  override readonly name = 'NotTheOwnerError'
  constructor(
    message: string,
    readonly tenantId: string,
    readonly userId: string,
  ) {
    super(message)
  }
}

/** Your list of roles does not have this one. */
export class UnknownRoleError extends TenancyError {
  get publicError() { return { code: 'UNKNOWN_ROLE', status: 422 } }
  override readonly name = 'UnknownRoleError'
  readonly field = 'roleKey'
  constructor(readonly roleKey: string) {
    super(`${JSON.stringify(roleKey)} is not one of your roles`)
  }
}

/** Another team has this slug. */
export class SlugTakenError extends TenancyError {
  get publicError() { return { code: 'SLUG_TAKEN', status: 409 } }
  override readonly name = 'SlugTakenError'
  constructor(
    message: string,
    readonly slug: string,
  ) {
    super(message)
  }
}

export class MembershipFrozenError extends TenancyError {
  get publicError() { return { code: 'MEMBERSHIP_FROZEN', status: 403 } }
  override readonly name = 'MembershipFrozenError'
  constructor(
    message: string,
    readonly tenantId: string,
    readonly userId: string,
  ) {
    super(message)
  }
}

export class ScopeViolationError extends TenancyError {
  override readonly name = 'ScopeViolationError'
  constructor(
    message: string,
    readonly tenantId: string,
  ) {
    super(message)
  }
}

/** What each role may do: `{ editor: ['projects:read', 'projects:write'] }`. */
export type RoleMap = Record<string, readonly string[]>

export type TenancyDeps<S extends Record<string, unknown> = Record<string, never>> = {
  store: TenancyStore
  isolation?: IsolationAdapter<S>
  /** Everything that each role may do, or an adapter such as `dbRoles`, which keeps the roles in your database. */
  roles: RoleMap | RbacAdapter
}

/** These calls don't ask who makes them. Check the permissions of the signed-in user with `can` before you change a team. */
export type Tenancy<S extends Record<string, unknown> = Record<string, never>> = {
  scopeQuerier?(q: Querier<S>, tenantId: string): ScopedQuerier<S>
  /**
   * The user as they act for this team, for every package that asks who does something. Without capabilities for strangers, frozen members
   * and teams that are not active.
   */
  actor(tenantId: string, userId: string): Promise<{ userId: string; tenantId: string; capabilities: string[] }>
  /** Whether this user has the permission in this team. False for strangers, frozen members and teams that are not active. */
  can(tenantId: string, userId: string, permission: string): Promise<boolean>
  createTenant(input: CreateTenantInput): Promise<Tenant>
  getTenant(tenantId: string): Promise<Tenant | null>
  suspendTenant(tenantId: string): Promise<Tenant>
  addMember(membership: Membership): Promise<Membership>
  removeMember(tenantId: string, userId: string): Promise<void>
  setMemberRole(tenantId: string, userId: string, roleKey: string): Promise<Membership>
  /** Keeps a member out until `unfreezeMember`. */
  freezeMember(tenantId: string, userId: string): Promise<Membership>
  /** Lets an invited member in. It never brings back somebody who is frozen: that throws `MembershipFrozenError`. */
  approveMember(tenantId: string, userId: string): Promise<Membership>
  /** Gives a frozen member the status from before. Whoever was only invited still has to be approved. */
  unfreezeMember(tenantId: string, userId: string): Promise<Membership>
  listMembers(tenantId: string): Promise<Membership[]>
}

function randomId(): string {
  return crypto.randomUUID()
}

/**
 * Keeps teams and members in memory, for tests. Whoever creates a team is its first member, with `ownerRole`, which has to be a
 * role that your roles know. The last active member with this role can't be removed, frozen or given another role.
 */
export function createMemoryTenancyStore({ ownerRole = 'owner' }: { ownerRole?: string } = {}): TenancyStore {
  const tenants = new Map<string, Tenant>()
  const bySlug = new Map<string, string>()
  const memberships = new Map<string, Membership>()
  const beforeFreeze = new Map<string, MembershipStatus>()

  const memberKey = (tenantId: string, userId: string) => `${tenantId}:${userId}`
  const keepAnOwner = (tenantId: string, userId: string) => {
    const owners = [...memberships.values()].filter((each) => each.tenantId === tenantId && each.roleKey === ownerRole && each.status === 'active')
    if (owners.length === 1 && owners[0]?.userId === userId) throw new LastOwnerError('the last owner has to stay', tenantId, userId)
  }

  const assertStill = (tenantId: string, userId: string, was?: MemberState) => {
    const now = memberships.get(memberKey(tenantId, userId))
    if (was && now && (now.roleKey !== was.roleKey || now.status !== was.status)) throw new MemberChangedError('this member was changed', tenantId, userId)
  }

  return {
    async createTenant(input) {
      // The owner becomes a member with rights, so a visitor without a user ID must never be the same person.
      if (!input.ownerId?.trim()) throw new TypeError('ownerId must not be empty')
      const tenant: Tenant = {
        id: randomId(),
        slug: input.slug,
        name: input.name,
        status: input.status ?? 'active',
        ownerId: input.ownerId,
        createdAt: new Date(),
      }
      tenants.set(tenant.id, tenant)
      bySlug.set(tenant.slug, tenant.id)
      memberships.set(memberKey(tenant.id, tenant.ownerId), {
        tenantId: tenant.id, userId: tenant.ownerId, roleKey: ownerRole, status: 'active',
      })
      return tenant
    },
    async getTenant(tenantId) {
      return tenants.get(tenantId) ?? null
    },
    async getTenantBySlug(slug) {
      const id = bySlug.get(slug)
      return id ? (tenants.get(id) ?? null) : null
    },
    async suspendTenant(tenantId) {
      const tenant = tenants.get(tenantId)
      if (!tenant) throw new TenantNotFoundError('tenant not found', tenantId)
      const updated = { ...tenant, status: 'suspended' as const }
      tenants.set(tenantId, updated)
      return updated
    },
    async addMember(membership) {
      const key = memberKey(membership.tenantId, membership.userId)
      memberships.set(key, { ...membership })
      beforeFreeze.delete(key)
      return membership
    },
    async removeMember(tenantId, userId, was) {
      assertStill(tenantId, userId, was)
      keepAnOwner(tenantId, userId)
      memberships.delete(memberKey(tenantId, userId))
      beforeFreeze.delete(memberKey(tenantId, userId))
    },
    async setMemberRole(tenantId, userId, roleKey, was) {
      assertStill(tenantId, userId, was)
      const key = memberKey(tenantId, userId)
      const existing = memberships.get(key)
      if (!existing) throw new NotAMemberError('not a member', tenantId, userId)
      if (roleKey !== ownerRole) keepAnOwner(tenantId, userId)
      const updated = { ...existing, roleKey }
      memberships.set(key, updated)
      return updated
    },
    async freezeMember(tenantId, userId, was) {
      assertStill(tenantId, userId, was)
      const key = memberKey(tenantId, userId)
      const existing = memberships.get(key)
      if (!existing) throw new NotAMemberError('not a member', tenantId, userId)
      keepAnOwner(tenantId, userId)
      if (existing.status !== 'frozen') beforeFreeze.set(key, existing.status)
      const updated = { ...existing, status: 'frozen' as const }
      memberships.set(key, updated)
      return updated
    },
    async activateMember(tenantId, userId, from, was) {
      const key = memberKey(tenantId, userId)
      const existing = memberships.get(key)
      if (!existing) throw new NotAMemberError('not a member', tenantId, userId)
      if (was && existing.roleKey !== was.roleKey) throw new MemberChangedError('this member was changed', tenantId, userId)
      if (existing.status !== from) return existing
      const updated = { ...existing, status: (from === 'frozen' && beforeFreeze.get(key)) || 'active' as const }
      memberships.set(key, updated)
      beforeFreeze.delete(key)
      return updated
    },
    async listMembers(tenantId) {
      return [...memberships.values()].filter((m) => m.tenantId === tenantId)
    },
    async getMembership(tenantId, userId) {
      return memberships.get(memberKey(tenantId, userId)) ?? null
    },
    async listTeamsOf(userId) {
      return [...memberships.values()].filter((each) => each.userId === userId && each.status === 'active').flatMap(({ tenantId, roleKey }) => {
        const tenant = tenants.get(tenantId)
        return tenant?.status === 'active' ? [{ id: tenant.id, slug: tenant.slug, name: tenant.name, ownerId: tenant.ownerId, roleKey }] : []
      }).sort((a, b) => a.name.localeCompare(b.name))
    },
    async handOver(tenantId, from, to, then) {
      const [owner, next, tenant] = [memberships.get(memberKey(tenantId, from)), memberships.get(memberKey(tenantId, to)), tenants.get(tenantId)]
      if (!tenant || owner?.status !== 'active' || owner.roleKey !== ownerRole) throw new NotTheOwnerError('not an owner of this team', tenantId, from)
      if (from === to || next?.status !== 'active') throw new NotAMemberError('not an active member', tenantId, to)
      memberships.set(memberKey(tenantId, to), { ...next, roleKey: ownerRole })
      if ('leave' in then) memberships.delete(memberKey(tenantId, from))
      else memberships.set(memberKey(tenantId, from), { ...owner, roleKey: then.roleKey })
      tenants.set(tenantId, { ...tenant, ownerId: to })
    },
  }
}

async function capabilitiesOf(store: TenancyStore, rbac: RbacAdapter, tenantId: string, userId: string): Promise<string[]> {
  const tenant = await store.getTenant(tenantId)
  if (!tenant || tenant.status !== 'active') return []

  const membership = await store.getMembership(tenantId, userId)
  if (!membership || membership.status !== 'active') return []

  return rbac.resolveCapabilities({
    userId,
    tenantId,
    roleKey: membership.roleKey,
  })
}

export function createTenancy<S extends Record<string, unknown> = Record<string, never>>(
  deps: TenancyDeps<S>,
): Tenancy<S> {
  const { store, isolation } = deps
  const rbac = rolesOf(deps.roles)
  const activate = async (tenantId: string, userId: string, from: 'pending_approval' | 'frozen') => {
    if (!store.activateMember) throw new TypeError('your TenancyStore has no activateMember, so nobody can be let in')
    return store.activateMember(tenantId, userId, from)
  }

  return {
    ...(isolation
      ? { scopeQuerier: (q: Querier<S>, tenantId: string) => isolation.scopeQuerier(q, tenantId) }
      : {}),
    actor: async (tenantId, userId) => ({ userId, tenantId, capabilities: await capabilitiesOf(store, rbac, tenantId, userId) }),
    can: async (tenantId, userId, permission) => (await capabilitiesOf(store, rbac, tenantId, userId)).includes(permission),
    createTenant: (input) => store.createTenant(input),
    getTenant: (tenantId) => store.getTenant(tenantId),
    suspendTenant: async (tenantId) => {
      const tenant = await store.suspendTenant(tenantId)
      return tenant
    },
    addMember: (membership) => store.addMember(membership),
    removeMember: (tenantId, userId) => store.removeMember(tenantId, userId),
    setMemberRole: (tenantId, userId, roleKey) =>
      store.setMemberRole(tenantId, userId, roleKey),
    freezeMember: (tenantId, userId) => store.freezeMember(tenantId, userId),
    approveMember: async (tenantId, userId) => {
      const member = await activate(tenantId, userId, 'pending_approval')
      if (member.status === 'frozen') throw new MembershipFrozenError('this member is frozen', tenantId, userId)
      return member
    },
    unfreezeMember: (tenantId, userId) => activate(tenantId, userId, 'frozen'),
    listMembers: (tenantId) => store.listMembers(tenantId),
  }
}
