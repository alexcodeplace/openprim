/** The page of a team: who is in it, and what somebody may change there. Every call asks first whether this person may. */
import { assertCan, type Actor } from '@openprim/util/actor'
import { MembershipFrozenError, NotAMemberError, type AfterHandOver, type Membership, type TeamOfUser, type TenancyStore } from './index.js'
import { createRoleRules, teamOf, type People, type RoleRuleOptions } from './role-rules.js'

export type { Actor } from '@openprim/util/actor'
export type { People, RoleRuleOptions } from './role-rules.js'

export type MembersOptions<P extends { userId: string } = { userId: string }> = RoleRuleOptions & {
  /** From `dbTenants(db)`, or `dbTenants(tx)` to save a change together with yours. */
  store: TenancyStore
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

export function createMembers<P extends { userId: string } = { userId: string }>({ store, roles, manage, see = manage, people }: MembersOptions<P>): Members<P> {
  const rules = createRoleRules({ roles, manage })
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
    async setRole(actor, userId, roleKey) {
      const { tenantId, was } = await mayChange(actor, userId, roleKey)
      return store.setMemberRole(tenantId, userId, roleKey, was)
    },
    async remove(actor, userId) {
      const { tenantId, was } = await mayChange(actor, userId)
      await store.removeMember(tenantId, userId, was)
    },
    async freeze(actor, userId) {
      const { tenantId, was } = await mayChange(actor, userId)
      return store.freezeMember(tenantId, userId, was)
    },
    async unfreeze(actor, userId) {
      const { tenantId, was } = await mayChange(actor, userId)
      if (!store.activateMember) throw new TypeError('your TenancyStore has no activateMember, so nobody can be let in')
      return store.activateMember(tenantId, userId, 'frozen', was)
    },
    async approve(actor, userId) {
      const { tenantId, was } = await mayChange(actor, userId)
      if (!store.activateMember) throw new TypeError('your TenancyStore has no activateMember, so nobody can be let in')
      const member = await store.activateMember(tenantId, userId, 'pending_approval', was)
      if (member.status === 'frozen') throw new MembershipFrozenError('this member is frozen', tenantId, userId)
      return member
    },
    async leave(actor) {
      const tenantId = teamOf(actor, manage)
      const member = await store.getMembership(tenantId, actor.userId)
      if (!member) throw new NotAMemberError('not a member', tenantId, actor.userId)
      // Without this entry, nobody would know any more that they were kept out, and an open invitation would let them in again.
      if (member.status === 'frozen') throw new MembershipFrozenError('this member is frozen', tenantId, actor.userId)
      await store.removeMember(tenantId, actor.userId, member)
    },
    async handOver(actor, userId, then) {
      if (!store.handOver) throw new TypeError('your TenancyStore has no handOver')
      const tenantId = teamOf(actor, manage)
      // That this is an owner, the store checks as it writes.
      if (!('leave' in then)) await rules.assertMayGive(actor, then.roleKey)
      await store.handOver(tenantId, actor.userId, userId, then)
    },
  }
}
