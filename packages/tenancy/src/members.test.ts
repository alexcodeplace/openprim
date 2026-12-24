import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryTenancyStore, createTenancy, type RbacAdapter, type TenancyStore } from './index.js'
import { createMembers, type Actor, type Members } from './members.js'

const roles = {
  owner: ['members:manage', 'projects:write', 'billing:manage'],
  admin: ['members:manage', 'projects:write'],
  viewer: [],
}
const people = vi.fn(async (ids: readonly string[]) => ids.map((userId) => (userId === 'vic' ? null : { userId, name: userId.toUpperCase() })))

let store: TenancyStore, page: Members<{ userId: string; name: string }>, id: string
const as = (userId: string): Promise<Actor> => createTenancy({ store, roles }).actor(id, userId)
beforeEach(async () => {
  people.mockClear()
  store = createMemoryTenancyStore();
  ({ id } = await store.createTenant({ slug: 'acme', name: 'Acme', ownerId: 'olga' }))
  for (const [userId, roleKey] of [['adam', 'admin'], ['anna', 'admin'], ['vic', 'viewer']] as const) await store.addMember({ tenantId: id, userId, roleKey, status: 'active' })
  page = createMembers({ store, roles, manage: 'members:manage', people })
})
const DENIED = { publicError: { status: 403 } }

describe('members', () => {
  it('are listed with what the app knows about them', async () => {
    const list = await page.list(await as('adam'))
    expect(Object.fromEntries(list.map(({ userId, person }) => [userId, person?.name ?? null]))).toEqual({ olga: 'OLGA', adam: 'ADAM', anna: 'ANNA', vic: null })
    expect(people).toHaveBeenCalledTimes(1)
    await expect(page.list(await as('vic'))).rejects.toMatchObject(DENIED)
    await expect(page.list(await as('stranger'))).rejects.toMatchObject(DENIED)
  })

  it('get no role that can do more than the one who gives it, and keep one that can', async () => {
    const adam = await as('adam')
    await page.setRole(adam, 'vic', 'admin')
    expect(await store.getMembership(id, 'vic')).toMatchObject({ roleKey: 'admin' })
    await expect(page.setRole(adam, 'vic', 'owner')).rejects.toMatchObject(DENIED)
    for (const change of [() => page.setRole(adam, 'olga', 'viewer'), () => page.remove(adam, 'olga'), () => page.freeze(adam, 'olga')]) await expect(change()).rejects.toMatchObject(DENIED)
    expect(await store.getMembership(id, 'olga')).toMatchObject({ roleKey: 'owner', status: 'active' })
  })

  it('never change themselves, and nobody changes anything without the right for it', async () => {
    await expect(page.setRole(await as('adam'), 'adam', 'viewer')).rejects.toMatchObject(DENIED)
    for (const userId of ['vic', 'stranger']) {
      const actor = await as(userId)
      for (const change of [() => page.remove(actor, 'adam'), () => page.setRole(actor, 'adam', 'viewer'), () => page.assertMayGive(actor, 'viewer')]) await expect(change()).rejects.toMatchObject(DENIED)
    }
    await expect(page.remove({ userId: 'olga', capabilities: roles.owner }, 'vic')).rejects.toMatchObject(DENIED)
  })

  it('get only roles that exist, and strangers are no members', async () => {
    const olga = await as('olga')
    for (const role of ['king', 'constructor', '']) await expect(page.setRole(olga, 'vic', role), role).rejects.toMatchObject({ name: 'UnknownRoleError', field: 'roleKey' })
    await expect(page.remove(olga, 'stranger')).rejects.toMatchObject({ name: 'NotAMemberError' })
    const other = await store.createTenant({ slug: 'other', name: 'Other', ownerId: 'eve' })
    await expect(page.remove(olga, 'eve')).rejects.toMatchObject({ name: 'NotAMemberError' })
    expect(await store.listMembers(other.id)).toHaveLength(1)
  })

  it('stay in the team with the role that was said when they hand it over with leave: false', async () => {
    await page.handOver(await as('olga'), 'adam', { leave: false, roleKey: 'viewer' } as never)
    expect(await store.getMembership(id, 'olga')).toMatchObject({ roleKey: 'viewer', status: 'active' })
    expect(await store.getMembership(id, 'adam')).toMatchObject({ roleKey: 'owner' })
  })

  it('are added only with a role that the one who adds them may give, and only once', async () => {
    const adam = await as('adam')
    expect(await page.add(adam, { userId: 'dan', roleKey: 'viewer' })).toEqual({ tenantId: id, userId: 'dan', roleKey: 'viewer', status: 'active' })
    await expect(page.add(adam, { userId: 'eve', roleKey: 'owner' })).rejects.toMatchObject(DENIED)
    await expect(page.add(await as('vic'), { userId: 'eve', roleKey: 'viewer' })).rejects.toMatchObject(DENIED)
    await expect(page.add(adam, { userId: 'olga', roleKey: 'viewer' })).rejects.toMatchObject({ name: 'AlreadyMemberError' })
    await expect(page.add(adam, { userId: ' ', roleKey: 'viewer' })).rejects.toBeInstanceOf(TypeError)
    expect(await store.getMembership(id, 'olga')).toMatchObject({ roleKey: 'owner' })
  })

  it('work with roles in the database of the app', async () => {
    const adapter: RbacAdapter = { resolveCapabilities: async ({ roleKey }) => [...(roles[roleKey as keyof typeof roles] ?? [])] }
    const rules = createMembers({ store, roles: adapter, manage: 'members:manage' })
    await expect(rules.assertMayGive(await as('adam'), 'owner')).rejects.toMatchObject(DENIED)
    await rules.assertMayGive(await as('adam'), 'admin')
  })

  it('can be kept out, let in and leave', async () => {
    const olga = await as('olga')
    expect(await page.freeze(olga, 'vic')).toMatchObject({ status: 'frozen' })
    await expect(page.approve(olga, 'vic')).rejects.toMatchObject({ name: 'MembershipFrozenError' })
    await expect(page.leave(await as('vic'))).rejects.toMatchObject({ name: 'MembershipFrozenError' })
    expect(await store.getMembership(id, 'vic')).toMatchObject({ status: 'frozen' })
    expect(await page.unfreeze(olga, 'vic')).toMatchObject({ status: 'active' })
    await page.leave(await as('vic'))
    expect(await store.getMembership(id, 'vic')).toBeNull()
    await expect(page.leave(olga)).rejects.toMatchObject({ name: 'LastOwnerError' })
    await expect(page.leave(await as('stranger'))).rejects.toMatchObject({ name: 'NotAMemberError' })
  })

  it('stay when they get a higher role, or are kept out, between the look and the change', async () => {
    const changing = (change: () => Promise<unknown>) => createMembers({ store: { ...store, getMembership: async (teamId, userId) => {
      const member = await store.getMembership(teamId, userId)
      await change()
      return member
    } }, roles, manage: 'members:manage' })
    const adam = await as('adam'), vic = await as('vic')
    for (const act of [(on: Members) => on.remove(adam, 'vic'), (on: Members) => on.freeze(adam, 'vic'), (on: Members) => on.setRole(adam, 'vic', 'admin')]) {
      await store.setMemberRole(id, 'vic', 'viewer')
      await expect(act(changing(() => store.setMemberRole(id, 'vic', 'owner')))).rejects.toMatchObject({ name: 'MemberChangedError' })
      expect(await store.getMembership(id, 'vic')).toMatchObject({ roleKey: 'owner', status: 'active' })
    }
    await store.freezeMember(id, 'anna')
    await store.addMember({ tenantId: id, userId: 'pia', roleKey: 'viewer', status: 'pending_approval' })
    for (const [userId, status, act] of [['anna', 'frozen', (on: Members) => on.unfreeze(adam, 'anna')], ['pia', 'pending_approval', (on: Members) => on.approve(adam, 'pia')]] as const) {
      await expect(act(changing(() => store.setMemberRole(id, userId, 'owner')))).rejects.toMatchObject({ name: 'MemberChangedError' })
      expect(await store.getMembership(id, userId)).toMatchObject({ roleKey: 'owner', status })
    }
    await expect(changing(() => store.freezeMember(id, 'vic')).leave(vic)).rejects.toMatchObject({ name: 'MemberChangedError' })
    expect(await store.getMembership(id, 'vic')).toMatchObject({ status: 'frozen' })
  })

  it('become the owner only through the owner', async () => {
    await expect(page.handOver(await as('adam'), 'vic', { leave: true })).rejects.toMatchObject({ name: 'NotTheOwnerError' })
    const olga = await as('olga')
    await expect(page.handOver(olga, 'adam', { roleKey: 'king' })).rejects.toMatchObject({ name: 'UnknownRoleError' })
    await page.handOver(olga, 'adam', { roleKey: 'viewer' })
    expect(await store.getMembership(id, 'adam')).toMatchObject({ roleKey: 'owner' })
    expect(await store.getMembership(id, 'olga')).toMatchObject({ roleKey: 'viewer' })
    expect(await page.teamsOf('olga')).toEqual([{ id, slug: 'acme', name: 'Acme', ownerId: 'adam', roleKey: 'viewer' }])
  })
})
