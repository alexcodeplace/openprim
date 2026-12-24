/**
 * Keys with which the programs of a customer use the app. A key belongs to the team, so it goes on working when the person who made it leaves.
 * Revoke it then, if they can have kept it.
 */
import { dbApiKeys } from '@openprim/auth/api-keys'
import { assertCan, type Actor } from '@openprim/util/actor'
import { refusal } from '@openprim/util/calls'
import { record, teamOf } from './audit.js'
import type { Db } from './db.js'
import type { Plans } from './plans.js'
import type { Teams } from './teams.js'

const CAPABILITIES = ['projects.read', 'reports.make']

export function createApiKeys(db: Db, { plans, teams }: { plans: Plans; teams: Teams }) {
  const keys = dbApiKeys(db, { isOwnerActive: async (teamId) => (await teams.getTenant(teamId))?.status === 'active' })
  return {
    /** Show `key` once. The database keeps only its hash. */
    async issue(actor: Actor) {
      assertCan(actor, 'keys.manage')
      const teamId = teamOf(actor)
      await plans.needIntegrations(teamId)
      for (const capability of CAPABILITIES) assertCan(actor, capability)
      return db.transaction(async (tx) => {
        const issued = await dbApiKeys(tx).issue({ owner: teamId, capabilities: CAPABILITIES })
        await record(tx, actor, 'key.issued', ['key', issued.id])
        return issued
      })
    },
    async list(actor: Actor) {
      assertCan(actor, 'keys.manage')
      return (await keys.list({ owner: teamOf(actor) })).items
    },
    async revoke(actor: Actor, id: string): Promise<void> {
      assertCan(actor, 'keys.manage')
      await db.transaction(async (tx) => {
        if (!(await dbApiKeys(tx).revoke({ id, owner: teamOf(actor) }))) throw refusal('NOT_FOUND', 404)
        await record(tx, actor, 'key.revoked', ['key', id])
      })
    },
    /** Who sends a request with `Authorization: Bearer <key>`. */
    async actorOf(request: Request): Promise<Actor> {
      const found = await keys.verify(/^Bearer (\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1] ?? '')
      if (!found) throw refusal('INVALID_KEY', 401)
      // The plan can have ended since the key was made.
      await plans.needIntegrations(found.owner)
      return { userId: `key:${found.id}`, tenantId: found.owner, capabilities: found.capabilities }
    },
  }
}
