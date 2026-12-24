import type { TransactionalDatabase } from '@openprim/db'
import { createPgliteClient } from '@openprim/db/pglite'
import { createD1Client, type PortableQuerier } from '@openprim/db/sqlite/d1'
import { startD1 } from '@tooling/vitest-config/d1'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createTenancy, LastOwnerError, MembershipFrozenError, NotAMemberError, TenantNotFoundError, type Tenancy, type TenancyStore } from '../index.js'
import { dbTenants, members, pushSchema, tenants, tenantSchema, type TenantSchema } from './index.js'

type Db = TransactionalDatabase<TenantSchema>

async function postgres() {
  const db = createPgliteClient({ schema: tenantSchema })
  return { db: db as Db, stop: () => db.$client.close() }
}
async function d1() {
  const { binding, stop } = await startD1()
  return { db: createD1Client(binding, { schema: tenantSchema }) as unknown as Db, stop }
}

const roles = { owner: ['projects:read', 'members:manage'], viewer: ['projects:read'] }

describe.each([['Postgres', postgres], ['D1', d1]] as const)('dbTenants on %s', (_name, open) => {
  let db: Db, stop: () => Promise<void>, store: TenancyStore, teams: Tenancy
  beforeAll(async () => {
    ({ db, stop } = await open())
    await pushSchema(db as PortableQuerier<TenantSchema>)
    await pushSchema(db as PortableQuerier<TenantSchema>) // a second time changes nothing
    store = dbTenants(db)
    teams = createTenancy({ store, roles })
  }, 60_000)
  beforeEach(async () => { await db.execute(sql`DELETE FROM tenancy_tenants`) })
  afterAll(async () => { await stop?.() })
  const acme = () => teams.createTenant({ slug: 'acme', name: 'Acme', ownerId: 'ann' })

  describe('a team', () => {
    it('belongs to whoever makes it, from the first moment', async () => {
      const team = await acme()
      expect(team).toMatchObject({ slug: 'acme', name: 'Acme', ownerId: 'ann', status: 'active', createdAt: expect.any(Date) })
      expect((await teams.actor(team.id, 'ann')).capabilities).toEqual(roles.owner)
      expect(await teams.listMembers(team.id)).toEqual([{ tenantId: team.id, userId: 'ann', roleKey: 'owner', status: 'active' }])
    })

    it.each(['', ' ', undefined as never, null as never])('needs an owner: it can not be created for %j', async (ownerId) => {
      await expect(teams.createTenant({ slug: 'acme', name: 'Acme', ownerId })).rejects.toThrow('ownerId must not be empty')
      expect(await db.select().from(tenants)).toEqual([])
    })

    it('gives the owner the role you name', async () => {
      const team = await dbTenants(db, { ownerRole: 'OWNER' }).createTenant({ slug: 'acme', name: 'Acme', ownerId: 'ann', status: 'pending' })
      expect(team.status).toBe('pending')
      expect(await store.getMembership(team.id, 'ann')).toMatchObject({ roleKey: 'OWNER' })
    })

    it('is found by its ID and its slug, and an ID that is none finds nothing', async () => {
      const team = await acme()
      expect(await store.getTenant(team.id)).toEqual(team)
      expect(await store.getTenantBySlug('acme')).toEqual(team)
      expect(await store.getTenant('nowhere')).toBeNull()
      expect(await store.getTenantBySlug('nowhere')).toBeNull()
      expect((await teams.actor('nowhere', 'ann')).capabilities).toEqual([])
    })

    it('can not take a slug that is taken, and leaves no owner behind', async () => {
      await acme()
      const taken = store.createTenant({ slug: 'acme', name: 'Another', ownerId: 'eve' })
      await expect(taken).rejects.toMatchObject({ name: 'SlugTakenError', slug: 'acme' })
      expect(await db.select().from(members).where(eq(members.userId, 'eve'))).toEqual([])
      expect(await db.select().from(tenants)).toHaveLength(1)
    })

    it('gives nobody anything once it is suspended', async () => {
      const team = await acme()
      expect((await teams.suspendTenant(team.id)).status).toBe('suspended')
      expect((await teams.actor(team.id, 'ann')).capabilities).toEqual([])
      await expect(teams.suspendTenant('nowhere')).rejects.toBeInstanceOf(TenantNotFoundError)
    })
  })

  describe('a member', () => {
    it('gets what the role allows, in this team only', async () => {
      const team = await acme()
      const other = await teams.createTenant({ slug: 'other', name: 'Other', ownerId: 'eve' })
      await teams.addMember({ tenantId: team.id, userId: 'bob', roleKey: 'viewer', status: 'active' })
      expect((await teams.actor(team.id, 'bob')).capabilities).toEqual(['projects:read'])
      expect((await teams.actor(other.id, 'bob')).capabilities).toEqual([])
      expect((await teams.setMemberRole(team.id, 'bob', 'owner')).roleKey).toBe('owner')
      expect((await teams.actor(team.id, 'bob')).capabilities).toEqual(roles.owner)
      expect((await teams.listMembers(team.id)).map(({ userId }) => userId)).toEqual(['ann', 'bob'])
      expect((await teams.listMembers(other.id)).map(({ userId }) => userId)).toEqual(['eve'])
    })

    it('gets nothing while invited or frozen, or after leaving', async () => {
      const team = await acme()
      await teams.addMember({ tenantId: team.id, userId: 'bob', roleKey: 'owner', status: 'pending_approval' })
      expect((await teams.actor(team.id, 'bob')).capabilities).toEqual([])
      await teams.addMember({ tenantId: team.id, userId: 'cat', roleKey: 'owner', status: 'active' })
      expect((await teams.freezeMember(team.id, 'cat')).status).toBe('frozen')
      expect((await teams.actor(team.id, 'cat')).capabilities).toEqual([])
      await teams.removeMember(team.id, 'bob')
      expect(await store.getMembership(team.id, 'bob')).toBeNull()
      await expect(teams.setMemberRole(team.id, 'bob', 'owner')).rejects.toBeInstanceOf(NotAMemberError)
      await expect(teams.freezeMember(team.id, 'bob')).rejects.toBeInstanceOf(NotAMemberError)
    })

    it('is not added twice, so an invitation can not unfreeze somebody or take a role away', async () => {
      const team = await acme()
      await teams.addMember({ tenantId: team.id, userId: 'bob', roleKey: 'owner', status: 'active' })
      await teams.freezeMember(team.id, 'bob')
      const again = teams.addMember({ tenantId: team.id, userId: 'bob', roleKey: 'viewer', status: 'active' })
      await expect(again).rejects.toMatchObject({ name: 'AlreadyMemberError', userId: 'bob' })
      expect(await store.getMembership(team.id, 'bob')).toMatchObject({ roleKey: 'owner', status: 'frozen' })
    })

    it('stays when they are the last active owner, whoever else was invited or frozen', async () => {
      const team = await acme()
      await teams.addMember({ tenantId: team.id, userId: 'bob', roleKey: 'owner', status: 'pending_approval' })
      await teams.addMember({ tenantId: team.id, userId: 'cat', roleKey: 'viewer', status: 'active' })
      for (const leave of [() => teams.removeMember(team.id, 'ann'), () => teams.freezeMember(team.id, 'ann'), () => teams.setMemberRole(team.id, 'ann', 'viewer')]) {
        await expect(leave()).rejects.toBeInstanceOf(LastOwnerError)
      }
      expect((await teams.setMemberRole(team.id, 'ann', 'owner')).roleKey).toBe('owner')
      expect(await store.getMembership(team.id, 'ann')).toMatchObject({ roleKey: 'owner', status: 'active' })
      await teams.setMemberRole(team.id, 'cat', 'owner')
      await teams.removeMember(team.id, 'ann')
      expect(await store.getMembership(team.id, 'ann')).toBeNull()
    })

    it('stays when two owners leave at once: one of them', async () => {
      const team = await acme()
      await teams.addMember({ tenantId: team.id, userId: 'bob', roleKey: 'owner', status: 'active' })
      const ends = await Promise.allSettled([teams.removeMember(team.id, 'ann'), teams.setMemberRole(team.id, 'bob', 'viewer')])
      expect(ends.map((end) => end.status).sort()).toEqual(['fulfilled', 'rejected'])
      expect((await teams.listMembers(team.id)).filter(({ roleKey }) => roleKey === 'owner')).toHaveLength(1)
    })

    it('is let in by an approval, which never brings a frozen member back', async () => {
      const team = await acme()
      const other = await teams.createTenant({ slug: 'other', name: 'Other', ownerId: 'eve' })
      for (const { id } of [team, other]) await teams.addMember({ tenantId: id, userId: 'bob', roleKey: 'viewer', status: 'pending_approval' })
      expect(await teams.unfreezeMember(team.id, 'bob')).toMatchObject({ status: 'pending_approval' })
      expect(await teams.approveMember(team.id, 'bob')).toEqual({ tenantId: team.id, userId: 'bob', roleKey: 'viewer', status: 'active' })
      expect(await teams.approveMember(team.id, 'bob')).toMatchObject({ status: 'active' }) // a second click
      expect((await teams.actor(team.id, 'bob')).capabilities).toEqual(['projects:read'])
      expect((await teams.actor(other.id, 'bob')).capabilities).toEqual([])

      await teams.freezeMember(team.id, 'bob')
      await expect(teams.approveMember(team.id, 'bob')).rejects.toBeInstanceOf(MembershipFrozenError)
      expect((await teams.actor(team.id, 'bob')).capabilities).toEqual([])
      expect(await teams.unfreezeMember(team.id, 'bob')).toMatchObject({ roleKey: 'viewer', status: 'active' })
      for (const letIn of [teams.approveMember, teams.unfreezeMember]) await expect(letIn(team.id, 'nobody')).rejects.toBeInstanceOf(NotAMemberError)
    })

    it('gets back what they were when they are unfrozen, so an invited one still waits for an approval', async () => {
      const { id } = await acme()
      await teams.addMember({ tenantId: id, userId: 'bob', roleKey: 'viewer', status: 'pending_approval' })
      await teams.freezeMember(id, 'bob')
      expect(await teams.freezeMember(id, 'bob')).toEqual({ tenantId: id, userId: 'bob', roleKey: 'viewer', status: 'frozen' }) // a second click
      await teams.setMemberRole(id, 'bob', 'owner')
      expect(await teams.unfreezeMember(id, 'bob')).toEqual({ tenantId: id, userId: 'bob', roleKey: 'owner', status: 'pending_approval' })
      expect((await teams.actor(id, 'bob')).capabilities).toEqual([])
      expect(await teams.approveMember(id, 'bob')).toMatchObject({ status: 'active' })

      await teams.freezeMember(id, 'bob')
      expect(await teams.unfreezeMember(id, 'bob')).toMatchObject({ status: 'active' })
      // Out and invited again: what was before is forgotten.
      await teams.freezeMember(id, 'bob')
      await teams.removeMember(id, 'bob')
      await teams.addMember({ tenantId: id, userId: 'bob', roleKey: 'viewer', status: 'pending_approval' })
      await teams.freezeMember(id, 'bob')
      expect(await teams.unfreezeMember(id, 'bob')).toMatchObject({ status: 'pending_approval' })
      expect(await teams.listMembers(id)).toEqual([
        { tenantId: id, userId: 'ann', roleKey: 'owner', status: 'active' }, { tenantId: id, userId: 'bob', roleKey: 'viewer', status: 'pending_approval' },
      ])
    })

    it('becomes active when they were added as frozen, because nothing was before', async () => {
      const { id } = await acme()
      await teams.addMember({ tenantId: id, userId: 'bob', roleKey: 'viewer', status: 'frozen' })
      await teams.freezeMember(id, 'bob')
      expect(await teams.unfreezeMember(id, 'bob')).toMatchObject({ status: 'active' })
    })

    it('needs a team that exists', async () => {
      const nowhere = teams.addMember({ tenantId: 'nowhere', userId: 'bob', roleKey: 'viewer', status: 'active' })
      await expect(nowhere).rejects.toBeInstanceOf(TenantNotFoundError)
      await expect(db.insert(members).values({ tenantId: 'nowhere', userId: 'bob', roleKey: 'viewer', status: 'active' })).rejects.toThrow()
    })

    it('goes with the team when it is deleted', async () => {
      const team = await acme()
      await db.delete(tenants).where(eq(tenants.id, team.id))
      expect(await db.select().from(members)).toEqual([])
    })
  })
})
