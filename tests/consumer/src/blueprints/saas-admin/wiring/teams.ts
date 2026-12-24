/** Teams, their members and invitations. The sign-in says who somebody is, and the team says what they may do. */
import { authUsers } from '@openprim/auth/engine-custom'
import { dbRateLimit } from '@openprim/db/rate-limit'
import { createTenancy } from '@openprim/tenancy'
import { dbTenants, members, tenants } from '@openprim/tenancy/store-db'
import { assertCan, type Actor } from '@openprim/util/actor'
import { refusal } from '@openprim/util/calls'
import { RateLimitedError } from '@openprim/util/rate-limit'
import { and, asc, eq } from 'drizzle-orm'
import { record, teamOf } from './audit.js'
import type { SignIn } from './auth.js'
import type { Db } from './db.js'
import type { AppJobs } from './jobs.js'

const member = ['projects.read', 'projects.write', 'reports.make']
const admin = [...member, 'members.manage', 'keys.manage', 'webhooks.manage', 'audit.read']
const ROLES: Record<string, readonly string[]> = { member, admin, owner: [...admin, 'billing.manage'] }
/** An owner is whoever made the team. */
export const INVITED_ROLES = ['member', 'admin'] as const

/** The purpose of the link in an invitation. A user has one for each team. */
export const invitationTo = (teamId: string) => `invitation:${teamId}`

export const createTeams = (db: Db) => createTenancy({ store: dbTenants(db), roles: ROLES })
export type Teams = ReturnType<typeof createTeams>

/** What the page of a team can do. */
export function createTeamCalls(db: Db, { teams, signIn: { auth, links }, jobs }: { teams: Teams; signIn: SignIn; jobs: AppJobs }) {
  // Anybody can make a team, so nobody may send emails to the whole world with one.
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
      if (!(await invitations.limit({ key: teamId })).success) throw new RateLimitedError()
      const userId = (await auth.getUser({ email }))?.userId ?? (await auth.createUser({ email })).userId
      const known = (await teams.listMembers(teamId)).find((each) => each.userId === userId)
      if (!known) await teams.addMember({ tenantId: teamId, userId, roleKey: role, status: 'pending_approval' })
      else if (known.status !== 'pending_approval') throw refusal('ALREADY_MEMBER', 409, 'email')
      else await teams.setMemberRole(teamId, userId, role)
      await db.transaction(async (tx) => {
        await jobs.add(tx, 'invitation', { teamId, userId })
        await record(tx, actor, 'member.invited', ['member', userId])
      })
    },

    /**
     * `isNew` says that this is their first team, so the app can sign them in. Everybody else signs in as always: an invitation that somebody
     * passed on must not open their other teams.
     */
    async join(teamId: string, secret: string): Promise<{ userId: string; isNew: boolean }> {
      const userId = await links.use(db, { purpose: invitationTo(teamId), secret })
      if (!userId) throw refusal('LINK_OVER', 400)
      const others = await db.select({ teamId: members.tenantId }).from(members).where(and(eq(members.userId, userId), eq(members.status, 'active'))).limit(1)
      await teams.approveMember(teamId, userId)
      await record(db, { userId, tenantId: teamId, capabilities: [] }, 'member.joined', ['member', userId])
      return { userId, isNew: others.length === 0 }
    },

    async remove(actor: Actor, userId: string): Promise<void> {
      assertCan(actor, 'members.manage')
      const teamId = teamOf(actor)
      const known = (await teams.listMembers(teamId)).find((each) => each.userId === userId)
      if (!known || userId === actor.userId) throw refusal('NOT_FOUND', 404)
      mayGive(actor, known.roleKey)
      await teams.removeMember(teamId, userId)
      await record(db, actor, 'member.removed', ['member', userId])
    },
  }
}
