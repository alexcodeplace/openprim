/**
 * Keys with which the programs of a customer use the app. A key belongs to the team, so it goes on working when the person who made it leaves.
 * Revoke it then, if they can have kept it.
 */
import { keyActor } from '@openprim/auth'
import { dbApiKeys } from '@openprim/auth/api-keys'
import { assertCan, type Actor } from '@openprim/util/actor'
import { refusal } from '@openprim/util/calls'
import { record, teamOf } from './audit.js'
import type { Db } from './db.js'
import { plans } from './plans.js'
import type { Teams } from './teams.js'

const CAPABILITIES = ['projects.read', 'reports.make']

export function createApiKeys(db: Db, { teams }: { teams: Teams }) {
  const keys = dbApiKeys(db, { isOwnerActive: async (teamId) => (await teams.getTenant(teamId))?.status === 'active' })
  return {
    /** Show `key` once. The database keeps only its hash. */
    async issue(actor: Actor, name: string) {
      assertCan(actor, 'keys.manage')
      const teamId = teamOf(actor)
      await plans.assertCan(db, teamId, 'integrations')
      if (!name.trim() || name.length > 100) throw refusal('INVALID_INPUT', 422, 'name')
      for (const capability of CAPABILITIES) assertCan(actor, capability)
      return db.transaction(async (tx) => {
        const issued = await dbApiKeys(tx).issue({ owner: teamId, name, capabilities: CAPABILITIES })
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
    /** The program that has this key, or null. */
    async actorOf(key: string): Promise<Actor | null> {
      const actor = await keyActor(keys, key)
      // The plan can have ended since the key was made.
      if (actor) await plans.assertCan(db, teamOf(actor), 'integrations')
      return actor
    },
  }
}
