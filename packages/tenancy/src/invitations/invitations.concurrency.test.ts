import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { startNativeProofDatabase } from '../../../../tools/native-financial-proof-db.mjs'
import type { TenancyStore } from '../index.js'
import { createMembers } from '../members.js'
import { dbTenants, tenantSchema } from '../store-db/index.js'
import { createInvitations, invitationsSchema, pushSchema, type InvitationEmail } from './index.js'

// On a real PostgreSQL with several connections: PGlite has one, so there everything happens one after the other.
const schema = { ...tenantSchema, ...invitationsSchema }
let pg: Awaited<ReturnType<typeof startNativeProofDatabase<typeof schema>>>
beforeAll(async () => { pg = await startNativeProofDatabase(schema, (db) => pushSchema(db)) }, 120_000)
afterAll(async () => { await pg?.stop() }, 30_000)

const roles = { owner: ['members:manage'], viewer: [] }
const FIVE = [1, 2, 3, 4, 5]
let store: TenancyStore, id: string, sent: InvitationEmail[], count = 0
beforeEach(async () => {
  store = dbTenants(pg.db)
  sent = [];
  ({ id } = await store.createTenant({ slug: `team-${++count}`, name: 'Team', ownerId: 'ann' }))
})
const make = () => createInvitations({
  db: pg.db, roles, manage: 'members:manage', rateLimit: { limit: async () => ({ success: true }) }, send: async (email) => { sent.push(email) },
})
const ann = () => ({ userId: 'ann', tenantId: id, capabilities: roles.owner })
const outcomes = async (calls: Promise<unknown>[]) => (await Promise.allSettled(calls)).map((each) => (each.status === 'fulfilled' ? 'done' : (each.reason as Error).name)).sort()

describe('at the same moment', () => {
  it('one link lets only one person in', async () => {
    await make().invite(ann(), { email: 'new@example.com', roleKey: 'viewer' })
    const { secret } = sent[0]!
    expect(await outcomes(FIVE.map((n) => make().accept(secret, { userId: `user-${n}`, anyAddress: true })))).toEqual([...FIVE.slice(1).map(() => 'InvitationOverError'), 'done'])
    expect(await store.listMembers(id)).toHaveLength(2)
  })

  it('five invitations of one address are one invitation and one email', async () => {
    const all = await Promise.all(FIVE.map(() => make().invite(ann(), { email: 'new@example.com', roleKey: 'viewer' })))
    expect(new Set(all.map((each) => each.id)).size).toBe(1)
    expect(sent).toHaveLength(1)
  })

  it('five people who accept, are added or are let in again take only the two seats that are left', async () => {
    class FullError extends Error { override readonly name = 'FullError' }
    const beforeJoin = async (_tx: unknown, { members }: { members: number }) => {
      // Long enough for the others to arrive.
      await new Promise((resolve) => { setTimeout(resolve, 50) })
      if (members >= 3) throw new FullError()
    }
    await store.addMember({ tenantId: id, userId: 'cold', roleKey: 'viewer', status: 'active' })
    await store.freezeMember(id, 'cold')
    const invitations = createInvitations({
      db: pg.db, roles, manage: 'members:manage', rateLimit: { limit: async () => ({ success: true }) }, send: async (email) => { sent.push(email) }, beforeJoin,
    })
    const members = createMembers({ store: dbTenants(pg.db), roles, manage: 'members:manage', beforeJoin })
    for (const name of ['a', 'b', 'c']) await invitations.invite(ann(), { email: `${name}@example.com`, roleKey: 'viewer' })
    expect(await outcomes([
      ...sent.map(({ secret, invitation: { email } }) => invitations.accept(secret, { userId: email, email })),
      members.add(ann(), { userId: 'dan', roleKey: 'viewer' }),
      members.unfreeze(ann(), 'cold'),
    ])).toEqual(['FullError', 'FullError', 'FullError', 'done', 'done'])
    expect((await store.listMembers(id)).filter(({ status }) => status === 'active')).toHaveLength(3)
  })

  it('several timers send a waiting email once', async () => {
    await createInvitations({ db: pg.db, roles, manage: 'members:manage', rateLimit: { limit: async () => ({ success: true }) } }).invite(ann(), { email: 'new@example.com', roleKey: 'viewer' })
    const numbers = await Promise.all(FIVE.map(() => make().sendWaiting()))
    expect(numbers.reduce((sum, each) => sum + each, 0)).toBe(1)
    expect(sent).toHaveLength(1)
  })

  it('an owner hands the team over to only one of two members', async () => {
    for (const userId of ['bob', 'cat']) await store.addMember({ tenantId: id, userId, roleKey: 'viewer', status: 'active' })
    expect(await outcomes(['bob', 'cat'].map((to) => store.handOver!(id, 'ann', to, { leave: true })))).toEqual(['NotTheOwnerError', 'done'])
    const owners = (await store.listMembers(id)).filter(({ roleKey }) => roleKey === 'owner')
    expect(owners).toHaveLength(1)
    expect((await store.getTenant(id))!.ownerId).toBe(owners[0]!.userId)
  })

  it('somebody who is added while they accept stays what they were added as', async () => {
    await make().invite(ann(), { email: 'new@example.com', roleKey: 'viewer' })
    const other = await pg.pool.connect()
    try {
      await other.query('begin')
      const { rows: [session] } = await other.query<{ pid: number }>('select pg_backend_pid() as pid')
      await other.query("insert into tenancy_members (tenant_id, user_id, role_key, status) values ($1, 'nina', 'editor', 'active')", [id])
      const accepting = make().accept(sent[0]!.secret, { userId: 'nina', email: 'new@example.com' }).catch((error: unknown) => error)
      await vi.waitFor(async () => {
        const { rows } = await pg.pool.query<{ n: string }>('select count(*) as n from pg_stat_activity where $1 = any(pg_blocking_pids(pid))', [session!.pid])
        expect(Number(rows[0]!.n)).toBeGreaterThan(0)
      }, { timeout: 10_000, interval: 10 })
      await other.query('commit')
      expect(await accepting).toEqual({ tenantId: id, userId: 'nina', roleKey: 'editor', status: 'active' })
    } finally {
      await other.query('rollback')
      other.release()
    }
    expect(await store.getMembership(id, 'nina')).toMatchObject({ roleKey: 'editor' })
  })

  it('adding and accepting give one member and no error of the database', async () => {
    for (const n of FIVE) {
      await make().invite(ann(), { email: `${n}@example.com`, roleKey: 'viewer' })
      const [added, accepted] = await Promise.allSettled([
        store.addMember({ tenantId: id, userId: `user-${n}`, roleKey: 'viewer', status: 'active' }), make().accept(sent.at(-1)!.secret, { userId: `user-${n}`, email: `${n}@example.com` }),
      ])
      expect(accepted).toMatchObject({ status: 'fulfilled' })
      if (added!.status === 'rejected') expect(added!.reason).toMatchObject({ name: 'AlreadyMemberError' })
    }
    expect(await store.listMembers(id)).toHaveLength(6)
  })

  it.each(['remove', 'freeze'] as const)('a new owner whom somebody wants to %s: the team keeps an active owner', async (how) => {
    await store.addMember({ tenantId: id, userId: 'bob', roleKey: 'viewer', status: 'active' })
    // Somebody holds the team, so that both wait and then come one after the other.
    const other = await pg.pool.connect()
    try {
      await other.query('begin')
      await other.query('select id from tenancy_tenants where id = $1 for no key update', [id])
      const both = outcomes([store.handOver!(id, 'ann', 'bob', { leave: true }), how === 'remove' ? store.removeMember(id, 'bob') : store.freezeMember(id, 'bob')])
      await vi.waitFor(async () => {
        const { rows } = await pg.pool.query<{ n: string }>("select count(*) as n from pg_stat_activity where wait_event_type = 'Lock'")
        expect(Number(rows[0]!.n)).toBeGreaterThanOrEqual(2)
      }, { timeout: 10_000, interval: 10 })
      await other.query('commit')
      // Whoever comes second finds a last owner, or a new owner who is no active member any more.
      expect([['LastOwnerError', 'done'], ['NotAMemberError', 'done']]).toContainEqual(await both)
    } finally {
      await other.query('rollback')
      other.release()
    }
    expect((await store.listMembers(id)).filter(({ roleKey, status }) => roleKey === 'owner' && status === 'active')).toHaveLength(1)
  })
})
