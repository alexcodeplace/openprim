import type { PostgresTransaction, TransactionalDatabase } from '@openprim/db'
import { d1 as openprimD1, type PortableQuerier } from '@openprim/db/d1'
import { lock } from '@openprim/db/locking'
import { pglite } from '@openprim/db/pglite'
import { startD1 } from '@tooling/vitest-config/d1'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryTenancyStore, createTenancy, type TenancyStore } from '../index.js'
import { createMembers, type Actor, type MembersOptions } from '../members.js'
import { dbTenants, members, pushSchema, tenantSchema, type TenantSchema } from './index.js'

type Db = TransactionalDatabase<TenantSchema>
async function postgres() {
  const db = pglite(tenantSchema)
  return { db: db as Db, stop: () => db.$client.close() }
}
async function d1() {
  const { binding, stop } = await startD1()
  return { db: openprimD1(binding, tenantSchema) as unknown as Db, stop }
}
const roles = { owner: ['members:manage', 'billing:manage'], admin: ['members:manage'], viewer: [] }
type Options = MembersOptions<{ userId: string }, TenantSchema>

describe.each([['Postgres', postgres], ['D1', d1]] as const)('a change of a member in one step with the app on %s', (_name, open) => {
  let db: Db, stop: () => Promise<void>, store: TenancyStore, id: string
  beforeAll(async () => {
    ({ db, stop } = await open())
    await pushSchema(db as PortableQuerier<TenantSchema>)
    await db.execute(sql`CREATE TABLE notes (id integer PRIMARY KEY, line text NOT NULL)`)
    store = dbTenants(db)
  }, 60_000)
  beforeEach(async () => {
    await db.execute(sql`DELETE FROM tenancy_tenants`)
    await db.execute(sql`DELETE FROM notes`);
    ({ id } = await store.createTenant({ slug: 'acme', name: 'Acme', ownerId: 'olga' }))
    await store.addMember({ tenantId: id, userId: 'vic', roleKey: 'viewer', status: 'active' })
    await store.addMember({ tenantId: id, userId: 'pia', roleKey: 'viewer', status: 'pending_approval' })
  })
  afterAll(async () => { await stop?.() })

  const as = (userId: string): Promise<Actor> => createTenancy({ store, roles }).actor(id, userId)
  const make = (more: Partial<Options>) => createMembers<{ userId: string }, TenantSchema>({ store: dbTenants(db), roles, manage: 'members:manage', ...more })
  const note: Options['alsoSave'] = ({ kind, member, userId }) =>
    [sql`INSERT INTO notes (id, line) VALUES ((SELECT count(*) FROM notes), ${`${kind} ${member.userId} ${member.roleKey} ${member.status} by ${userId}`})`]
  const notes = async () => (await db.execute<{ line: string }>(sql`SELECT line FROM notes ORDER BY id`)).map(({ line }) => line)

  it('saves its entry with every change, and none for a call that changes nothing', async () => {
    const members = make({ alsoSave: note }), olga = await as('olga')
    expect(await members.add(olga, { userId: 'dan', roleKey: 'viewer' })).toEqual({ tenantId: id, userId: 'dan', roleKey: 'viewer', status: 'active' })
    expect(await members.setRole(olga, 'dan', 'admin')).toMatchObject({ roleKey: 'admin' })
    await members.setRole(olga, 'dan', 'admin')
    expect(await members.freeze(olga, 'dan')).toMatchObject({ status: 'frozen' })
    await members.freeze(olga, 'dan')
    expect(await members.unfreeze(olga, 'dan')).toMatchObject({ roleKey: 'admin', status: 'active' })
    await members.unfreeze(olga, 'dan')
    expect(await members.approve(olga, 'pia')).toMatchObject({ status: 'active' })
    await members.remove(olga, 'pia')
    await members.leave(await as('vic'))
    await members.handOver(olga, 'dan', { leave: true })
    expect(await notes()).toEqual([
      'added dan viewer active by olga', 'role-changed dan admin active by olga', 'frozen dan admin frozen by olga', 'unfrozen dan admin active by olga',
      'approved pia viewer active by olga', 'removed pia viewer active by olga', 'left vic viewer active by vic', 'handed-over dan owner active by olga',
    ])
    expect(await store.listMembers(id)).toEqual([{ tenantId: id, userId: 'dan', roleKey: 'owner', status: 'active' }])
  })

  it('changes nothing when the entry can not be saved', async () => {
    const members = make({ alsoSave: () => [sql`INSERT INTO notes (id, line) VALUES (1, NULL)`] }), olga = await as('olga')
    const before = await store.listMembers(id)
    for (const change of [
      () => members.add(olga, { userId: 'dan', roleKey: 'viewer' }), () => members.setRole(olga, 'vic', 'admin'), () => members.freeze(olga, 'vic'), () => members.approve(olga, 'pia'),
      () => members.remove(olga, 'vic'), async () => members.leave(await as('vic')), () => members.handOver(olga, 'vic', { leave: true }),
    ]) await expect(change(), String(change)).rejects.toThrow()
    expect(await store.listMembers(id)).toEqual(before)
    expect((await store.getTenant(id))!.ownerId).toBe('olga')
  })

  it('asks whether there is room for everybody who becomes active, and for nobody else', async () => {
    let seats = 2
    const beforeJoin = vi.fn((_tx: unknown, { members }: { members: number }) => { if (members >= seats) throw new RangeError('the team is full') })
    const members = make({ beforeJoin, alsoSave: note }), olga = await as('olga')
    await expect(members.add(olga, { userId: 'dan', roleKey: 'viewer' })).rejects.toThrow('the team is full')
    await expect(members.approve(olga, 'pia')).rejects.toThrow('the team is full')
    // Not with toHaveBeenLastCalledWith: it looks into the transaction, and that has ended.
    expect(beforeJoin.mock.lastCall![1]).toEqual({ tenantId: id, userId: 'pia', roleKey: 'viewer', members: 2 })
    expect(await notes()).toEqual([])

    beforeJoin.mockClear()
    await members.setRole(olga, 'vic', 'admin')
    await members.freeze(olga, 'vic')
    // Whoever was only invited waits again after this, and takes no seat.
    await members.freeze(olga, 'pia')
    expect(await members.unfreeze(olga, 'pia')).toMatchObject({ status: 'pending_approval' })
    expect(beforeJoin).not.toHaveBeenCalled()

    expect(await members.approve(olga, 'pia')).toMatchObject({ status: 'active' })
    await expect(members.unfreeze(olga, 'vic')).rejects.toThrow('the team is full')
    expect(await store.getMembership(id, 'vic')).toMatchObject({ status: 'frozen' })
    seats = 3
    expect(await members.unfreeze(olga, 'vic')).toMatchObject({ roleKey: 'admin', status: 'active' })
  })

  it('answers a request without a role or an ID like one with a wrong one', async () => {
    const olga = await as('olga'), before = await store.listMembers(id)
    const adapter = { resolveCapabilities: async ({ roleKey }: { roleKey: string }) => roles[roleKey as keyof typeof roles] ?? [] }
    for (const members of [make({}), make({ alsoSave: note }), make({ roles: adapter })]) {
      for (const role of [undefined, null, '', ' ', 1, true, {}, ['admin']] as string[]) {
        const wrong = { name: 'UnknownRoleError', field: 'roleKey', publicError: { code: 'UNKNOWN_ROLE', status: 422 } }
        for (const change of [
          () => members.setRole(olga, 'vic', role), () => members.add(olga, { userId: 'dan', roleKey: role }), () => members.handOver(olga, 'vic', { roleKey: role }),
          () => members.assertMayGive(olga, role),
        ]) await expect(change(), `${JSON.stringify(role)} ${String(change)}`).rejects.toMatchObject(wrong)
      }
      for (const then of [undefined, null, {}, { leave: false }, { leave: 'yes' }] as never[]) {
        await expect(members.handOver(olga, 'vic', then), JSON.stringify(then)).rejects.toMatchObject({ name: 'UnknownRoleError' })
      }
      for (const nobody of [undefined, null, '', 1, {}, ['vic']] as string[]) {
        for (const change of [
          () => members.setRole(olga, nobody, 'viewer'), () => members.remove(olga, nobody), () => members.freeze(olga, nobody), () => members.unfreeze(olga, nobody),
          () => members.approve(olga, nobody), () => members.handOver(olga, nobody, { leave: true }), () => members.assertMayChange(olga, nobody),
        ]) await expect(change(), `${JSON.stringify(nobody)} ${String(change)}`).rejects.toMatchObject({ name: 'NotAMemberError', publicError: { status: 404 } })
      }
      // Whoever may change nothing hears only that.
      const vic = await as('vic')
      for (const change of [() => members.setRole(vic, 'olga', undefined as never), () => members.remove(vic, undefined as never), () => members.add(vic, { userId: 'dan', roleKey: undefined as never })]) {
        await expect(change()).rejects.toMatchObject({ publicError: { status: 403 } })
      }
    }
    expect(await store.listMembers(id)).toEqual(before)
    expect(await notes()).toEqual([])
  })

  it('keeps the rules of the store', async () => {
    const members = make({ alsoSave: note }), olga = await as('olga')
    await expect(members.leave(olga)).rejects.toMatchObject({ name: 'LastOwnerError' })
    await expect(members.add(olga, { userId: 'vic', roleKey: 'admin' })).rejects.toMatchObject({ name: 'AlreadyMemberError' })
    await expect(members.handOver(await as('vic'), 'olga', { leave: true })).rejects.toMatchObject({ name: 'NotTheOwnerError' })
    const step = dbTenants(db).withStep({ alsoSave: () => [sql`INSERT INTO notes (id, line) VALUES (9, 'wrong')`] })
    await expect(step.addMember({ tenantId: 'nowhere', userId: 'dan', roleKey: 'viewer', status: 'active' })).rejects.toMatchObject({ name: 'TenantNotFoundError' })
    await expect(step.addMember({ tenantId: id, userId: 'vic', roleKey: 'admin', status: 'active' })).rejects.toMatchObject({ name: 'AlreadyMemberError' })
    for (const change of [() => step.setMemberRole(id, 'eve', 'admin'), () => step.freezeMember(id, 'eve'), () => step.activateMember!(id, 'eve', 'frozen')]) await expect(change()).rejects.toMatchObject({ name: 'NotAMemberError' })
    for (const change of [() => step.setMemberRole(id, 'olga', 'viewer'), () => step.freezeMember(id, 'olga'), () => step.removeMember(id, 'olga')]) await expect(change()).rejects.toMatchObject({ name: 'LastOwnerError' })
    const was = { roleKey: 'admin', status: 'active' } as const
    for (const change of [
      () => step.setMemberRole(id, 'vic', 'viewer', was), () => step.freezeMember(id, 'vic', was), () => step.removeMember(id, 'vic', was), () => step.activateMember!(id, 'vic', 'frozen', was),
    ]) {
      await expect(change()).rejects.toMatchObject({ name: 'MemberChangedError' })
    }
    await step.removeMember(id, 'nobody')
    expect(await notes()).toEqual([])
    expect(await store.getMembership(id, 'vic')).toMatchObject({ roleKey: 'viewer', status: 'active' })
  })
})

it('gives beforeJoin and alsoSave the open transaction, also in one of the app', async () => {
  const { db, stop } = await postgres()
  try {
    await pushSchema(db)
    await db.execute(sql`CREATE TABLE notes (line text NOT NULL)`)
    const { id } = await dbTenants(db).createTenant({ slug: 'acme', name: 'Acme', ownerId: 'olga' })
    const olga: Actor = { userId: 'olga', tenantId: id, capabilities: roles.owner }
    const seen: unknown[] = []
    const membersOn = (on: Db | PostgresTransaction<TenantSchema>) => createMembers({
      store: dbTenants(on), roles, manage: 'members:manage',
      // What `plans.assertRoom` of @openprim/entitlements does with it: a lock works only in an open transaction.
      async beforeJoin(tx, { tenantId, members: active }) {
        await lock(tx, `seats:${tenantId}`)
        seen.push([active, (await tx.select().from(members).where(eq(members.tenantId, tenantId))).length])
      },
      alsoSave: ({ kind, member }) => [sql`INSERT INTO notes (line) VALUES (${`${kind} ${member.userId}`})`],
    })
    await membersOn(db).add(olga, { userId: 'a', roleKey: 'viewer' })
    const inOne = (userId: string, breaks: boolean) => db.transaction(async (tx) => {
      await membersOn(tx).add(olga, { userId, roleKey: 'viewer' })
      if (breaks) throw new Error('something else went wrong')
    })
    await inOne('b', false)
    await expect(inOne('c', true)).rejects.toThrow('something else went wrong')
    expect(seen).toEqual([[1, 1], [2, 2], [3, 3]])
    // The transaction of the app takes the member and the entry with it.
    expect((await dbTenants(db).listMembers(id)).map(({ userId }) => userId)).toEqual(['a', 'b', 'olga'])
    expect(await db.execute(sql`SELECT line FROM notes`)).toEqual([{ line: 'added a' }, { line: 'added b' }])
  } finally {
    await stop()
  }
}, 60_000)

it('needs a store that can do it', () => {
  const store = createMemoryTenancyStore()
  expect(() => createMembers({ store, roles, manage: 'members:manage', beforeJoin: () => undefined })).toThrow('withStep')
  expect(() => createMembers({ store, roles, manage: 'members:manage', alsoSave: () => [] })).toThrow('withStep')
})
