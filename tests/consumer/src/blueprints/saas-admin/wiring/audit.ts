/** Who did what in a team. An entry is saved in the transaction of the change, so there is none without the other. */
import { auditLog, listAudit } from '@openprim/audit'
import { assertCan, type Actor } from '@openprim/util/actor'
import { refusal } from '@openprim/util/calls'
import type { Db, On } from './db.js'

/** The team that somebody acts for. Every query of the app asks for it here, so none can forget it. */
export function teamOf({ tenantId }: Actor): string {
  if (!tenantId) throw refusal('NO_TEAM', 422, 'team')
  return tenantId
}

export async function record(on: On, actor: Actor, action: string, [entityType, entityId]: readonly [type: string, id: string]): Promise<void> {
  await on.insert(auditLog).values({ actorId: actor.userId, action, entityType, entityId, tenantId: teamOf(actor) })
}

export async function listLog(db: Db, actor: Actor, cursor?: string) {
  assertCan(actor, 'audit.read')
  return listAudit(db, { tenantId: teamOf(actor), cursor })
}
