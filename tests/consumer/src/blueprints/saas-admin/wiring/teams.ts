/** Teams, their members and invitations. The sign-in says who somebody is, and the team says what they may do. */
import { authUsers } from '@openprim/auth/engine-custom'
import { dbRateLimit } from '@openprim/db/rate-limit'
import { createTenancy } from '@openprim/tenancy'
import { dbTenants, members, tenants } from '@openprim/tenancy/store-db'
import { assertCan, type Actor } from '@openprim/util/actor'
import { refusal } from '@openprim/util/calls'
import { RateLimitedError } from '@openprim/util/rate-limit'
import { and, asc, eq, isNull, ne } from 'drizzle-orm'
import { record, teamOf } from './audit.js'
import type { SignIn } from './auth.js'
import type { Db, On } from './db.js'
import type { AppJobs } from './jobs.js'

const member = ['projects.read', 'projects.write', 'reports.make']
const admin = [...member, 'members.manage', 'keys.manage', 'webhooks.manage', 'audit.read']
const ROLES: Record<string, readonly string[]> = { member, admin, owner: [...admin, 'billing.manage'] }
/** An owner is whoever made the team. */
export const INVITED_ROLES = ['member', 'admin'] as const

/** The purpose of the link in an invitation. A user has one for each team. */
export const invitationTo = (teamId: string) => `invitation:${teamId}`

/** Also in a transaction, which has everything that it needs of the database. */
export const createTeams = (on: On) => createTenancy({ store: dbTenants(on as Db), roles: ROLES })
export type Teams = ReturnType<typeof createTeams>

/** What the page of a team can do. */
export function createTeamCalls(db: Db, { teams, signIn: { auth, links }, jobs }: { teams: Teams; signIn: SignIn; jobs: AppJobs }) {
  // Counted for the person and not for the team, because anybody can make as many teams as they like, and nobody may write to the whole world.
  const invitations = dbRateLimit(db, { name: 'invitations', limit: 30, seconds: 24 * 60 * 60 })

  /** Nobody gives a role that can do more than they can, or touches somebody who can. */
  const mayGive = (actor: Actor, role: string) => {
    assertCan(actor, 'members.manage')
    for (const capability of ROLES[role] ?? []) assertCan(actor, capability)
  }

  return {
    async create({ userId }: Actor, name: string, slug: string) {
      if (!name.trim() || name.length > 60) throw refusal('INVALID_INPUT', 422, 'name')
      if (!/^[a-z\d](?:[a-z\d-]{1,38})[a-z\d]$/.test(slug)) throw refusal('INVALID_INPUT', 422, 'slug')
      const team = await teams.createTenant({ name: name.trim(), slug, ownerId: userId })
      return { id: team.id, name: team.name, slug: team.slug }
    },

    /** The teams of somebody, for the menu. */
    listOf: ({ userId }: Actor) => db.select({ id: tenants.id, name: tenants.name, slug: tenants.slug, role: members.roleKey })
      .from(members).innerJoin(tenants, eq(tenants.id, members.tenantId))
      .where(and(eq(members.userId, userId), eq(members.status, 'active'), eq(tenants.status, 'active'))).orderBy(asc(tenants.name)),

    async listMembers(actor: Actor) {
      assertCan(actor, 'projects.read')
      return db.select({ userId: members.userId, email: authUsers.email, role: members.roleKey, status: members.status })
        .from(members).innerJoin(authUsers, eq(authUsers.id, members.userId)).where(eq(members.tenantId, teamOf(actor))).orderBy(asc(authUsers.email))
    },

    /** They are in when they open the link in the email. The same call again sends another one. */
    async invite(actor: Actor, email: string, role: (typeof INVITED_ROLES)[number]): Promise<void> {
      mayGive(actor, role)
      const teamId = teamOf(actor)
      // `createUser` takes any text.
      if (!/^[\w.!#$%&'*+/=?^`{|}~-]+@[a-z\d-]+(?:\.[a-z\d-]+)+$/i.test(email)) throw refusal('INVALID_INPUT', 422, 'email')
      if (!(await invitations.limit({ key: actor.userId })).success) throw new RateLimitedError()
      const userId = (await auth.getUser({ email }))?.userId ?? (await auth.createUser({ email })).userId
      await db.transaction(async (tx) => {
        const teams = createTeams(tx)
        const known = (await teams.listMembers(teamId)).find((each) => each.userId === userId)
        if (!known) await teams.addMember({ tenantId: teamId, userId, roleKey: role, status: 'pending_approval' })
        else if (known.status !== 'pending_approval') throw refusal('ALREADY_MEMBER', 409, 'email')
        else await teams.setMemberRole(teamId, userId, role)
        await jobs.add(tx, 'invitation', { teamId, userId })
        await record(tx, actor, 'member.invited', ['member', userId])
      })
    },

    /**
     * `isNew` says that the invitation made this account, so the app can sign them in. Whoever has a password or another team signs in as
     * always: an invitation that somebody passed on must not open an account that is in use.
     */
    async join(teamId: string, secret: string): Promise<{ userId: string; isNew: boolean }> {
      return db.transaction(async (tx) => {
        const userId = await links.use(tx, { purpose: invitationTo(teamId), secret })
        if (!userId) throw refusal('LINK_OVER', 400)
        const unused = await tx.select({ id: authUsers.id }).from(authUsers)
          .leftJoin(members, and(eq(members.userId, authUsers.id), ne(members.status, 'pending_approval')))
          .where(and(eq(authUsers.id, userId), isNull(authUsers.passwordHash), isNull(members.userId)))
        await createTeams(tx).approveMember(teamId, userId)
        await record(tx, { userId, tenantId: teamId, capabilities: [] }, 'member.joined', ['member', userId])
        return { userId, isNew: unused.length > 0 }
      })
    },

    async remove(actor: Actor, userId: string): Promise<void> {
      assertCan(actor, 'members.manage')
      const teamId = teamOf(actor)
      await db.transaction(async (tx) => {
        const teams = createTeams(tx)
        const known = (await teams.listMembers(teamId)).find((each) => each.userId === userId)
        if (!known || userId === actor.userId) throw refusal('NOT_FOUND', 404)
        mayGive(actor, known.roleKey)
        await teams.removeMember(teamId, userId)
        await record(tx, actor, 'member.removed', ['member', userId])
      })
    },
  }
}
