import type { Querier } from '@openprim/db'
import { and, eq, sql, type SQL } from 'drizzle-orm'
import { members, tenants } from './schema.js'

/** How many active members a team has. */
export async function countActive<S extends Record<string, unknown>>(on: Querier<S>, tenantId: string): Promise<number> {
  const [row] = await on.select({ count: sql<number | string>`count(*)` }).from(members).where(and(eq(members.tenantId, tenantId), eq(members.status, 'active')))
  return Number(row!.count)
}

/** For a batch on D1: nobody came or went since they were counted. */
export const activeIs = (tenantId: string, count: number): SQL => sql`(SELECT count(*) FROM tenancy_members WHERE tenant_id = ${tenantId} AND status = 'active') = ${count}`

/**
 * On Postgres: whoever changes the members of a team waits here for the others, and then sees what they did. With `update`, nobody can be added
 * either until this transaction ends.
 *
 * In a transaction of the app at another level, the second one would not see it. Also at `serializable`, where Postgres only looks at other
 * transactions of that level.
 */
export async function holdTeam<S extends Record<string, unknown>>(on: Querier<S>, tenantId: string, strength: 'no key update' | 'update'): Promise<void> {
  const [team] = await on.select({ level: sql<string>`current_setting('transaction_isolation')` }).from(tenants).where(eq(tenants.id, tenantId)).for(strength)
  if (team?.level === 'repeatable read' || team?.level === 'serializable') {
    throw new TypeError(`a change of members needs a transaction at read committed, and yours is at ${team.level}`)
  }
}
