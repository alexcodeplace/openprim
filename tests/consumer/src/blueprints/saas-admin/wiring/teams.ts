/** Teams, their members and invitations. The sign-in says who somebody is, and the team says what they may do. */
import { auditStatement } from '@openprim/audit'
import { authUsers } from '@openprim/auth/engine-custom'
import { dbRateLimit } from '@openprim/db/rate-limit'
import { createTenancy } from '@openprim/tenancy'
import { createInvitations } from '@openprim/tenancy/invitations'
import { createMembers, type BeforeJoin } from '@openprim/tenancy/members'
import { dbTenants } from '@openprim/tenancy/store-db'
import type { Actor } from '@openprim/util/actor'
import { refusal } from '@openprim/util/calls'
import { inArray } from 'drizzle-orm'
import type { SignIn } from './auth.js'
import type { Db, Schema } from './db.js'
import type { Emails } from './mail.js'
import { plans } from './plans.js'

const member = ['projects.read', 'projects.write', 'reports.make']
const admin = [...member, 'members.manage', 'keys.manage', 'webhooks.manage', 'audit.read']
const roles: Record<string, readonly string[]> = { member, admin, owner: [...admin, 'billing.manage'] }
const manage = 'members.manage'

export const createTeams = (db: Db) => createTenancy({ store: dbTenants(db), roles })
export type Teams = ReturnType<typeof createTeams>

/** What the page of a team can do. */
export function createTeamCalls(db: Db, { teams, signIn: { auth }, emails }: { teams: Teams; signIn: SignIn; emails: Emails }) {
  const people = async (ids: readonly string[]) => db.select({ userId: authUsers.id, email: authUsers.email }).from(authUsers).where(inArray(authUsers.id, [...ids]))
  const beforeJoin: BeforeJoin<Schema> = (tx, { tenantId, members }) => plans.assertRoom(tx, tenantId, 'seats', async () => members)

  const members = createMembers({
    store: dbTenants(db), roles, manage, see: 'projects.read', people, beforeJoin,
    alsoSave: ({ kind, member, userId }, on) => [auditStatement(on, {
      actorId: userId, action: `member.${kind}`, entityType: 'member', entityId: member.userId, tenantId: member.tenantId,
    })],
  })
  const invitations = createInvitations({
    db, roles, manage, people, beforeJoin,
    send: ({ invitation, team, secret }) => emails.invitation(invitation.email, team.name, secret),
    rateLimit: dbRateLimit(db, { name: 'invitations', limit: 30, seconds: 24 * 60 * 60 }),
    alsoSave: ({ kind, invitation, userId }, on) => [auditStatement(on, {
      actorId: userId, action: `invitation.${kind}`, entityType: 'invitation', entityId: invitation.id, tenantId: invitation.tenantId,
    })],
  })

  return {
    members,
    invitations,

    async create({ userId }: Actor, name: string, slug: string) {
      if (!name.trim() || name.length > 60) throw refusal('INVALID_INPUT', 422, 'name')
      if (!/^[a-z\d](?:[a-z\d-]{1,38})[a-z\d]$/.test(slug)) throw refusal('INVALID_INPUT', 422, 'slug')
      return teams.createTenant({ name: name.trim(), slug, ownerId: userId })
    },

    /** For somebody who is signed in. Nobody has a session without a link that was sent to their address, so the address of the account is theirs. */
    async join({ userId }: Actor, secret: string) {
      const user = await auth.getUser({ userId })
      if (!user) throw refusal('INVALID_SESSION', 401)
      return invitations.accept(secret, { userId, email: user.email })
    },
  }
}
