import type { Querier } from '@openprim/db'
import { eq, sql } from 'drizzle-orm'
import { tenants } from './schema.js'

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
