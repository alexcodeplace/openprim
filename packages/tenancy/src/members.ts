/** The page of a team: who is in it, and what somebody may change there. Every call asks first whether this person may. */
import type { PortableQuerier } from '@openprim/db/d1'
import { assertCan, type Actor } from '@openprim/util/actor'
import type { SQLWrapper } from 'drizzle-orm'
import { AlreadyMemberError, MembershipFrozenError, NotAMemberError, type AfterHandOver, type BeforeJoin, type Membership, type MemberStep, type TeamOfUser, type TenancyStore } from './index.js'
import { createRoleRules, teamOf, type People, type RoleRuleOptions } from './role-rules.js'

export type { Actor } from '@openprim/util/actor'
export type { BeforeJoin, Joining } from './index.js'
export type { People, RoleRuleOptions } from './role-rules.js'

export type MemberChange = {
  kind: 'added' | 'role-changed' | 'removed' | 'frozen' | 'unfrozen' | 'approved' | 'left' | 'handed-over'
  /** As they are after it, or as they were when they are gone. For `handed-over`, the new owner. */
  member: Membership
  /** Who did it. */
  userId: string
}

export type MembersOptions<P extends { userId: string } = { userId: string }, S extends Record<string, unknown> = Record<string, unknown>> = RoleRuleOptions & {
  /** From `dbTenants(db)`, or `dbTenants(tx)` to save a change together with yours. */
  store: TenancyStore & { withStep?(step: MemberStep<S>): TenancyStore }
  /** Whether there is room for one more. It is asked before `add`, `approve` and `unfreeze` make somebody an active member, and it refuses by throwing. */
  beforeJoin?: BeforeJoin<S>
  /**
   * What is saved together with a change, such as an entry in your log. It gives queries that have not run yet, and may be asked twice, so it does
   * nothing else: `(change, db) => [auditStatement(db, …)]`. A call that changes nothing, such as the role that they have already, doesn't ask.
   */
  alsoSave?: (change: MemberChange, db: PortableQuerier<S>) => readonly SQLWrapper[] | Promise<readonly SQLWrapper[]>
  /** What somebody needs to see the list. `manage` unless you say otherwise. */
  see?: string
  /** Names and emails for `list`: `(ids) => Promise.all(ids.map((userId) => auth.getUser({ userId })))`, for example. */
  people?: People<P>
}

/** `actor` is who does it, from `teams.actor(teamId, userId)`, and everything happens in `actor.tenantId`. */
export type Members<P extends { userId: string } = { userId: string }> = {
  /** The teams in which somebody is active, by name, for a menu. Take the user from the session: it asks nobody for permission. */
  teamsOf(userId: string): Promise<TeamOfUser[]>
  /** Everybody in the team. `person` is what `people` found, or null. */
  list(actor: Actor): Promise<(Membership & { person: P | null })[]>
  /** Throws `PermissionDeniedError` unless this person may give somebody this role, and `UnknownRoleError` for one that you don't have. */
  assertMayGive(actor: Actor, roleKey: string): Promise<void>
  /** Throws unless this person may change that member, and give them `roleKey` if you say one. Nobody may change themselves. */
  assertMayChange(actor: Actor, userId: string, roleKey?: string): Promise<void>
  /**
   * Makes somebody a member without asking them. Take the ID from your own data, such as the directory of a company, and never from the request: the
   * team sees the name and email of whoever is added. Everybody else gets an invitation. Throws `AlreadyMemberError` for a member, also for one who
   * is frozen.
   */
  add(actor: Actor, input: { userId: string; roleKey: string }): Promise<Membership>
  setRole(actor: Actor, userId: string, roleKey: string): Promise<Membership>
  remove(actor: Actor, userId: string): Promise<void>
  /** Keeps a member out until `unfreeze`. */
  freeze(actor: Actor, userId: string): Promise<Membership>
  unfreeze(actor: Actor, userId: string): Promise<Membership>
  /** Lets somebody in who has the status `pending_approval`. */
  approve(actor: Actor, userId: string): Promise<Membership>
  /** This person leaves the team. The last owner can't: hand the team over first. Somebody who is frozen can't either. */
  leave(actor: Actor): Promise<void>
  /**
   * An owner makes another active member the owner, and gets another role or leaves, in one step. The team has an owner at every moment, and
   * `ownerId` of the team changes, too.
   */
  handOver(actor: Actor, userId: string, then: AfterHandOver): Promise<void>
}

export function createMembers<P extends { userId: string } = { userId: string }, S extends Record<string, unknown> = Record<string, unknown>>(
  { store, roles, manage, see = manage, people, beforeJoin, alsoSave }: MembersOptions<P, S>,
): Members<P> {
  const rules = createRoleRules({ roles, manage })
  if ((beforeJoin || alsoSave) && !store.withStep) throw new TypeError('beforeJoin and alsoSave need a TenancyStore with withStep, such as dbTenants')
  /** The store for one change, which saves what belongs to it. */
  const to = (kind: MemberChange['kind'], { userId }: Actor): TenancyStore => beforeJoin || alsoSave
    ? store.withStep!({ beforeJoin, alsoSave: alsoSave && ((db, member) => alsoSave({ kind, member, userId }, db)) })
    : store
  /** Says who they are, so that the store changes them only if nobody else did in between, such as an owner who gave them a higher role. */
  const mayChange = async (actor: Actor, userId: string, roleKey?: string) => ({ was: await rules.assertMayChange(store, actor, userId, roleKey), tenantId: teamOf(actor, manage) })

  return {
    async teamsOf(userId) {
      if (!store.listTeamsOf) throw new TypeError('your TenancyStore has no listTeamsOf')
      return store.listTeamsOf(userId)
    },
    async list(actor) {
      const tenantId = teamOf(actor, see)
      assertCan(actor, see)
      const members = await store.listMembers(tenantId)
      const found = new Map((people && members.length > 0 ? await people(members.map(({ userId }) => userId)) : []).flatMap((person) => (person ? [[person.userId, person] as const] : [])))
      return members.map((member) => ({ ...member, person: found.get(member.userId) ?? null }))
    },
    assertMayGive: rules.assertMayGive,
    async assertMayChange(actor, userId, roleKey) { await rules.assertMayChange(store, actor, userId, roleKey) },
    async add(actor, { userId, roleKey }) {
      await rules.assertMayGive(actor, roleKey)
      if (typeof userId !== 'string' || !userId.trim()) throw new TypeError('userId must not be empty')
      const tenantId = teamOf(actor, manage)
      if (await store.getMembership(tenantId, userId)) throw new AlreadyMemberError('already a member', tenantId, userId)
      return to('added', actor).addMember({ tenantId, userId, roleKey, status: 'active' })
    },
    async setRole(actor, userId, roleKey) {
      // For `assertMayChange`, undefined means that the role stays. Here it is a role that is missing.
      const { tenantId, was } = await mayChange(actor, userId, roleKey ?? '')
      return to('role-changed', actor).setMemberRole(tenantId, userId, roleKey, was)
    },
    async remove(actor, userId) {
      const { tenantId, was } = await mayChange(actor, userId)
      await to('removed', actor).removeMember(tenantId, userId, was)
    },
    async freeze(actor, userId) {
      const { tenantId, was } = await mayChange(actor, userId)
      return to('frozen', actor).freezeMember(tenantId, userId, was)
    },
    async unfreeze(actor, userId) {
      const { tenantId, was } = await mayChange(actor, userId)
      if (!store.activateMember) throw new TypeError('your TenancyStore has no activateMember, so nobody can be let in')
      return to('unfrozen', actor).activateMember!(tenantId, userId, 'frozen', was)
    },
    async approve(actor, userId) {
      const { tenantId, was } = await mayChange(actor, userId)
      if (!store.activateMember) throw new TypeError('your TenancyStore has no activateMember, so nobody can be let in')
      const member = await to('approved', actor).activateMember!(tenantId, userId, 'pending_approval', was)
      if (member.status === 'frozen') throw new MembershipFrozenError('this member is frozen', tenantId, userId)
      return member
    },
    async leave(actor) {
      const tenantId = teamOf(actor, manage)
      const member = await store.getMembership(tenantId, actor.userId)
      if (!member) throw new NotAMemberError('not a member', tenantId, actor.userId)
      // Without this entry, nobody would know any more that they were kept out, and an open invitation would let them in again.
      if (member.status === 'frozen') throw new MembershipFrozenError('this member is frozen', tenantId, actor.userId)
      await to('left', actor).removeMember(tenantId, actor.userId, member)
    },
    async handOver(actor, userId, then) {
      if (!store.handOver) throw new TypeError('your TenancyStore has no handOver')
      const tenantId = teamOf(actor, manage)
      if (typeof userId !== 'string') throw new NotAMemberError('not a member', tenantId, userId)
      // Only `true` means that they leave: `{ leave: false }` is no reason to take somebody out of their team.
      const { leave, roleKey } = (then ?? {}) as { leave?: unknown; roleKey: string }
      const after: AfterHandOver = leave === true ? { leave } : { roleKey }
      // That this is an owner, the store checks as it writes.
      if (!('leave' in after)) await rules.assertMayGive(actor, roleKey)
      await to('handed-over', actor).handOver!(tenantId, actor.userId, userId, after)
    },
  }
}
