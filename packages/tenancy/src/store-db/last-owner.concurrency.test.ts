import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { startNativeProofDatabase } from '../../../../tools/native-financial-proof-db.mjs'
import { LastOwnerError, TenantNotFoundError, type TenancyStore } from '../index.js'
import { dbTenants, pushSchema, tenantSchema } from './index.js'

// On a real PostgreSQL with two connections: PGlite has one, so there one owner always leaves after the other.
let pg: Awaited<ReturnType<typeof startNativeProofDatabase<typeof tenantSchema>>>
beforeAll(async () => {
  pg = await startNativeProofDatabase(tenantSchema, async (db) => {
    await pushSchema(db)
    // The first line is for new connections, the second for the one that is open.
    await db.execute(sql`alter database postgres set default_transaction_isolation = 'repeatable read'`)
    await db.execute(sql`set default_transaction_isolation = 'repeatable read'`)
  })
}, 120_000)
afterAll(async () => { await pg?.stop() }, 30_000)

const somebodyWaitsFor = (pid: number) => vi.waitFor(async () => {
  const { rows } = await pg.pool.query<{ n: string }>('select count(*) as n from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [pid])
  expect(Number(rows[0]!.n)).toBeGreaterThan(0)
}, { timeout: 10_000, interval: 10 })

describe('the last owner stays when the other one leaves at the same moment', () => {
  it.each([
    ['remove', (store: TenancyStore, teamId: string) => store.removeMember(teamId, 'ann')],
    ['freeze', (store: TenancyStore, teamId: string) => store.freezeMember(teamId, 'ann')],
    ['role', (store: TenancyStore, teamId: string) => store.setMemberRole(teamId, 'ann', 'viewer')],
  ] as [string, (store: TenancyStore, teamId: string) => Promise<unknown>][])('%s', async (slug, leave) => {
    const store = dbTenants(pg.db)
    const { id } = await store.createTenant({ slug, name: slug, ownerId: 'ann' })
    await store.addMember({ tenantId: id, userId: 'bob', roleKey: 'owner', status: 'active' })

    // Bob leaves on a connection of his own, and is not done yet when Ann starts.
    const bob = await pg.pool.connect()
    try {
      await bob.query('begin')
      const { rows: [session] } = await bob.query<{ pid: number; level: string }>("select pg_backend_pid() as pid, current_setting('default_transaction_isolation') as level")
      expect(session!.level).toBe('repeatable read')
      await bob.query('select id from tenancy_tenants where id = $1 for no key update', [id])
      await bob.query("delete from tenancy_members where tenant_id = $1 and user_id = 'bob'", [id])
      const ann = leave(store, id).then(() => 'left', (error: unknown) => error)
      await somebodyWaitsFor(session!.pid)
      await bob.query('commit')
      expect(await ann).toBeInstanceOf(LastOwnerError)
    } finally {
      await bob.query('rollback')
      bob.release()
    }
    expect(await store.listMembers(id)).toEqual([{ tenantId: id, userId: 'ann', roleKey: 'owner', status: 'active' }])
  })
})

it('adds nobody to a team that is deleted at the same moment', async () => {
  const store = dbTenants(pg.db)
  const { id } = await store.createTenant({ slug: 'gone', name: 'Gone', ownerId: 'ann' })
  const other = await pg.pool.connect()
  try {
    await other.query('begin')
    const { rows: [session] } = await other.query<{ pid: number }>('select pg_backend_pid() as pid')
    await other.query('delete from tenancy_tenants where id = $1', [id])
    const bob = store.addMember({ tenantId: id, userId: 'bob', roleKey: 'viewer', status: 'active' }).then(() => 'added', (error: unknown) => error)
    await somebodyWaitsFor(session!.pid)
    await other.query('commit')
    expect(await bob).toBeInstanceOf(TenantNotFoundError)
  } finally {
    await other.query('rollback')
    other.release()
  }
})
