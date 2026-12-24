import { assertCan, PermissionDeniedError, type Actor } from '@openprim/util/actor'
import { NotAMemberError, UnknownRoleError, type Membership, type RbacAdapter, type RoleMap, type TenancyStore } from './index.js'
import { isRoleName, mayExist, rolesOf } from './roles.js'

/** Looks up the users of your app, for a page that shows names. Leave out whom you do not find, or give null. */
export type People<P extends { userId: string } = { userId: string }> = (userIds: readonly string[]) => Promise<readonly (P | null)[]>

export type RoleRuleOptions = {
  /** The same as in `createTenancy`. */
  roles: RoleMap | RbacAdapter
  /** What somebody needs to change the members of their team, such as `members:manage`. */
  manage: string
}

/** The team that somebody acts for. Without one there is nothing that they may change. */
export function teamOf(actor: Actor, manage: string): string {
  if (!actor.tenantId) throw new PermissionDeniedError(manage)
  return actor.tenantId
}

/** Nobody gives a role that can do more than they can themselves, or changes somebody who can. */
export function createRoleRules({ roles, manage }: RoleRuleOptions) {
  const { resolveCapabilities } = rolesOf(roles)

  async function assertHolds(actor: Actor, roleKey: string): Promise<void> {
    const tenantId = teamOf(actor, manage)
    assertCan(actor, manage)
    for (const capability of await resolveCapabilities({ userId: actor.userId, tenantId, roleKey })) assertCan(actor, capability)
  }

  async function assertMayGive(actor: Actor, roleKey: string): Promise<void> {
    teamOf(actor, manage)
    assertCan(actor, manage)
    if (!isRoleName(roleKey)) throw new UnknownRoleError(roleKey)
    await assertHolds(actor, roleKey)
    if (!mayExist(roles, roleKey)) throw new UnknownRoleError(roleKey)
  }

  /** The same for somebody who is not here now: whether a member with `held` may give `roleKey`. */
  async function mayGive({ userId, tenantId, roleKey: held }: Pick<Membership, 'userId' | 'tenantId' | 'roleKey'>, roleKey: string): Promise<boolean> {
    if (!mayExist(roles, roleKey)) return false
    const own = new Set(await resolveCapabilities({ userId, tenantId, roleKey: held }))
    return own.has(manage) && (await resolveCapabilities({ userId, tenantId, roleKey })).every((each) => own.has(each))
  }

  return {
    mayGive,
    assertHolds,
    assertMayGive,
    async assertMayChange(store: Pick<TenancyStore, 'getMembership'>, actor: Actor, userId: string, roleKey?: string): Promise<Membership> {
      const tenantId = teamOf(actor, manage)
      assertCan(actor, manage)
      // An ID that is missing belongs to nobody, and not every database can look for it.
      const member = typeof userId === 'string' ? await store.getMembership(tenantId, userId) : null
      if (!member) throw new NotAMemberError('not a member', tenantId, userId)
      if (userId === actor.userId) throw new PermissionDeniedError(manage)
      await assertHolds(actor, member.roleKey)
      if (roleKey !== undefined) await assertMayGive(actor, roleKey)
      return member
    },
  }
}
