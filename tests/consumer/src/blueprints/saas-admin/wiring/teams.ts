/** Teams, their members and invitations. The sign-in says who somebody is, and the team says what they may do. */
import { auditStatement } from '@openprim/audit'
import { authUsers } from '@openprim/auth/engine-custom'
import { dbRateLimit } from '@openprim/db/rate-limit'
import { createTenancy } from '@openprim/tenancy'
import { createInvitations } from '@openprim/tenancy/invitations'
import { createMembers, type Members } from '@openprim/tenancy/members'
import { dbTenants } from '@openprim/tenancy/store-db'
import type { Actor } from '@openprim/util/actor'
import { refusal } from '@openprim/util/calls'
import { inArray } from 'drizzle-orm'
import { record } from './audit.js'
import type { SignIn } from './auth.js'
import type { Db, Tx } from './db.js'
import type { Emails } from './mail.js'

const member = ['projects.read', 'projects.write', 'reports.make']
const admin = [...member, 'members.manage', 'keys.manage', 'webhooks.manage', 'audit.read']
const roles: Record<string, readonly string[]> = { member, admin, owner: [...admin, 'billing.manage'] }
const manage = 'members.manage'

export const createTeams = (db: Db) => createTenancy({ store: dbTenants(db), roles })
export type Teams = ReturnType<typeof createTeams>

/** What the page of a team can do. */
export function createTeamCalls(db: Db, { teams, signIn: { auth }, emails }: { teams: Teams; signIn: SignIn; emails: Emails }) {
  const people = async (ids: readonly string[]) => db.select({ userId: authUsers.id, email: authUsers.email }).from(authUsers).where(inArray(authUsers.id, [...ids]))
  const membersOn = (on: Db | Tx) => createMembers({ store: dbTenants(on), roles, manage, see: 'projects.read', people })

  /** A change of the members, saved together with its entry in the log. */
  const change = (actor: Actor, action: string, userId: string, work: (members: Members<{ userId: string; email: string }>) => Promise<unknown>): Promise<void> =>
    db.transaction(async (tx) => {
      await work(membersOn(tx))
      await record(tx, actor, action, ['member', userId])
    })

  const invitations = createInvitations({
    db, roles, manage, people,
    send: ({ invitation, team, secret }) => emails.invitation(invitation.email, team.name, secret),
    rateLimit: dbRateLimit(db, { name: 'invitations', limit: 30, seconds: 24 * 60 * 60 }),
    alsoSave: ({ kind, invitation, userId }, on) => [auditStatement(on, {
      actorId: userId, action: `invitation.${kind}`, entityType: 'invitation', entityId: invitation.id, tenantId: invitation.tenantId,
    })],
  })

  return {
    members: membersOn(db),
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

    remove: (actor: Actor, userId: string) => change(actor, 'member.removed', userId, (members) => members.remove(actor, userId)),
    leave: (actor: Actor) => change(actor, 'member.left', actor.userId, (members) => members.leave(actor)),
    handOver: (actor: Actor, userId: string, leave: boolean) =>
      change(actor, 'team.handed-over', userId, (members) => members.handOver(actor, userId, leave ? { leave } : { roleKey: 'admin' })),
  }
}
