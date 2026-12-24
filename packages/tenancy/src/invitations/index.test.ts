import type { TransactionalDatabase } from '@openprim/db'
import { d1 as openprimD1, type PortableQuerier } from '@openprim/db/d1'
import { lock } from '@openprim/db/locking'
import { pglite } from '@openprim/db/pglite'
import { system } from '@openprim/util/actor'
import { startD1 } from '@tooling/vitest-config/d1'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTenancy, type TenancyStore } from '../index.js'
import { dbTenants, members, tenantSchema } from '../store-db/index.js'
import {
  createInvitations, invitations, invitationsSchema, isInvitationAddressError, isInvitationOverError, pushSchema,
  type Actor, type InvitationEmail, type Invitations, type InvitationsOptions,
} from './index.js'

const schema = { ...tenantSchema, ...invitationsSchema }
type Db = TransactionalDatabase<typeof schema>
async function postgres() {
  const db = pglite(schema)
  return { db: db as Db, stop: () => db.$client.close() }
}
async function d1() {
  const { binding, stop } = await startD1()
  return { db: openprimD1(binding, schema) as unknown as Db, stop }
}

const roles = { owner: ['members:manage', 'billing:manage'], admin: ['members:manage'], viewer: [] }
const DAY = 24 * 60 * 60_000
const DENIED = { publicError: { status: 403 } }

describe.each([['Postgres', postgres], ['D1', d1]] as const)('invitations on %s', (_name, open) => {
  let db: Db, stop: () => Promise<void>, store: TenancyStore, id: string, now: Date
  let sent: InvitationEmail[], limit: ReturnType<typeof vi.fn<(attempt: { key: string }) => Promise<{ success: boolean }>>>
  beforeAll(async () => {
    ({ db, stop } = await open())
    await pushSchema(db as PortableQuerier<typeof schema>)
    await pushSchema(db as PortableQuerier<typeof schema>) // a second time changes nothing
    await db.execute(sql`CREATE TABLE notes (line text NOT NULL)`)
    store = dbTenants(db)
  }, 60_000)
  beforeEach(async () => {
    await db.execute(sql`DELETE FROM tenancy_tenants`)
    await db.execute(sql`DELETE FROM notes`)
    sent = []
    now = new Date('2026-12-24T10:00:00.000Z')
    limit = vi.fn<(attempt: { key: string }) => Promise<{ success: boolean }>>(async () => ({ success: true }));
    ({ id } = await store.createTenant({ slug: 'acme', name: 'Acme', ownerId: 'olga' }))
    await store.addMember({ tenantId: id, userId: 'adam', roleKey: 'admin', status: 'active' })
    await store.addMember({ tenantId: id, userId: 'vic', roleKey: 'viewer', status: 'active' })
  })
  afterAll(async () => { await stop?.() })

  const make = (more: Partial<InvitationsOptions<typeof schema>> = {}): Invitations => createInvitations<typeof schema>({
    db: db as PortableQuerier<typeof schema>, roles, manage: 'members:manage', rateLimit: { limit }, now: () => now, onError: () => undefined,
    send: async (email) => { sent.push(email) }, ...more,
  })
  const as = (userId: string, teamId = id): Promise<Actor> => createTenancy({ store, roles }).actor(teamId, userId)
  const invite = async (email = 'new@example.com', roleKey = 'viewer', by = 'adam') => make().invite(await as(by), { email, roleKey })
  const memberIds = async () => (await store.listMembers(id)).map(({ userId }) => userId)

  it('let somebody in once, with the role that was given', async () => {
    const invitation = await invite(' New@Example.com ')
    expect(invitation).toEqual({ id: expect.any(String), tenantId: id, email: 'new@example.com', roleKey: 'viewer', invitedBy: 'adam', createdAt: now, expiresAt: new Date(now.getTime() + 7 * DAY), sentAt: now })
    expect(sent).toHaveLength(1)
    const [{ secret, team }] = sent as [InvitationEmail]
    expect(team).toEqual({ id, slug: 'acme', name: 'Acme' })
    // The database does not know the link.
    expect(JSON.stringify(await db.select().from(invitations))).not.toContain(secret)
    expect(await make().find(secret)).toEqual({ email: 'new@example.com', roleKey: 'viewer', team, expiresAt: invitation.expiresAt })

    expect(await make().accept(secret, { userId: 'nina', email: 'NEW@example.com' })).toEqual({ tenantId: id, userId: 'nina', roleKey: 'viewer', status: 'active' })
    expect(await store.getMembership(id, 'nina')).toMatchObject({ roleKey: 'viewer', status: 'active' })
    expect(await make().find(secret)).toBeNull()
    await expect(make().accept(secret, { userId: 'nina', email: 'new@example.com' })).rejects.toSatisfy(isInvitationOverError)
    expect(await make().list(await as('adam'))).toEqual([])
  })

  it('are for the address that was invited, unless the app says otherwise', async () => {
    await invite()
    const { secret } = sent[0]!
    for (const email of ['other@example.com', '', 'New <new@example.com>', undefined as never]) {
      await expect(make().accept(secret, { userId: 'eve', email }), email).rejects.toSatisfy(isInvitationAddressError)
    }
    await expect(make().accept(secret, { userId: 'eve', anyAddress: false as never })).rejects.toSatisfy(isInvitationAddressError)
    await expect(make().accept(secret, { userId: ' ', email: 'new@example.com' })).rejects.toBeInstanceOf(TypeError)
    expect(await memberIds()).not.toContain('eve')
    // The link still works for the right one.
    expect(await make().accept(secret, { userId: 'nina', anyAddress: true })).toMatchObject({ userId: 'nina' })
  })

  it('end after some days, and a wrong link opens nothing', async () => {
    await invite()
    const { secret } = sent[0]!
    for (const wrong of ['', 'x', undefined as never]) {
      expect(await make().find(wrong)).toBeNull()
      await expect(make().accept(wrong, { userId: 'nina', email: 'new@example.com' })).rejects.toSatisfy(isInvitationOverError)
    }
    now = new Date(now.getTime() + 7 * DAY)
    expect(await make().find(secret)).toBeNull()
    await expect(make().accept(secret, { userId: 'nina', email: 'new@example.com' })).rejects.toSatisfy(isInvitationOverError)
    expect(await make().list(await as('adam'))).toEqual([])
    // The same address can be invited anew.
    await invite()
    expect(await make().find(sent[1]!.secret)).not.toBeNull()
  })

  it('answer a request without a role or an ID like one with a wrong one', async () => {
    const adam = await as('adam')
    const adapter = { resolveCapabilities: async ({ roleKey }: { roleKey: string }) => roles[roleKey as keyof typeof roles] ?? [] }
    for (const invited of [make(), make({ roles: adapter })]) {
      for (const roleKey of [undefined, null, '', ' ', 1, {}, ['viewer']] as string[]) {
        await expect(invited.invite(adam, { email: 'new@example.com', roleKey }), JSON.stringify(roleKey)).rejects.toMatchObject({ name: 'UnknownRoleError', publicError: { status: 422 } })
      }
      for (const nothing of [undefined, null, '', 1, {}] as string[]) {
        for (const act of [invited.takeBack, invited.sendAgain] as ((actor: Actor, id: string) => Promise<unknown>)[]) {
          await expect(act(adam, nothing), JSON.stringify(nothing)).rejects.toMatchObject({ name: 'InvitationNotFoundError', publicError: { status: 404 } })
        }
      }
    }
    expect(await make().list(adam)).toEqual([])
    expect(sent).toEqual([])
    expect(limit).not.toHaveBeenCalled()
  })

  it('come only from somebody who may give the role, and only into their own team', async () => {
    await expect(invite('new@example.com', 'owner', 'adam')).rejects.toMatchObject(DENIED)
    await expect(invite('new@example.com', 'viewer', 'vic')).rejects.toMatchObject(DENIED)
    await expect(invite('new@example.com', 'viewer', 'stranger')).rejects.toMatchObject(DENIED)
    await expect(invite('new@example.com', 'king', 'olga')).rejects.toMatchObject({ name: 'UnknownRoleError' })
    await expect(invite('Ada <ada@example.com>')).rejects.toMatchObject({ name: 'InvitationEmailError', field: 'email' })
    const { id: open } = await invite('boss@example.com', 'owner', 'olga')
    const other = await store.createTenant({ slug: 'other', name: 'Other', ownerId: 'eve' })
    const eve = await as('eve', other.id), adam = await as('adam')
    expect(await make().list(eve)).toEqual([])
    for (const act of [make().takeBack, make().sendAgain] as ((actor: Actor, id: string) => Promise<unknown>)[]) {
      await expect(act(eve, open)).rejects.toMatchObject({ name: 'InvitationNotFoundError' })
      await expect(act(eve, 'nothing')).rejects.toMatchObject({ name: 'InvitationNotFoundError' })
      await expect(act(adam, open)).rejects.toMatchObject(DENIED)
      await expect(act(await as('vic'), open)).rejects.toMatchObject(DENIED)
    }
    // Nor can somebody make a high invitation a low one.
    await expect(invite('boss@example.com', 'viewer', 'adam')).rejects.toMatchObject(DENIED)
    expect(sent).toHaveLength(1)
  })

  it('are one for each address, and a second one changes the role', async () => {
    const first = await invite()
    expect(await invite()).toEqual(first)
    expect(await invite('NEW@example.com', 'admin')).toEqual({ ...first, roleKey: 'admin' })
    expect(sent).toHaveLength(1)
    expect(await make().accept(sent[0]!.secret, { userId: 'nina', email: 'new@example.com' })).toMatchObject({ roleKey: 'admin' })
  })

  it('are one and one email when two people invite at the same moment', async () => {
    const both = await Promise.all([invite('new@example.com', 'viewer', 'adam'), invite('new@example.com', 'viewer', 'olga')])
    expect(both[0].id).toBe(both[1].id)
    expect(await make().list(await as('adam'))).toHaveLength(1)
    expect(sent).toHaveLength(1)
  })

  it('can be taken back', async () => {
    const { id: open } = await invite()
    await make().takeBack(await as('adam'), open)
    expect(await make().find(sent[0]!.secret)).toBeNull()
    await expect(make().accept(sent[0]!.secret, { userId: 'nina', email: 'new@example.com' })).rejects.toSatisfy(isInvitationOverError)
    await expect(make().takeBack(await as('adam'), open)).rejects.toMatchObject({ name: 'InvitationNotFoundError' })
  })

  it('can be sent again: the time starts anew, and the link before ends', async () => {
    const { id: open } = await invite()
    now = new Date(now.getTime() + 5 * DAY)
    expect(await make().sendAgain(await as('adam'), open)).toMatchObject({ id: open, sentAt: now, expiresAt: new Date(now.getTime() + 7 * DAY) })
    expect(await make().find(sent[0]!.secret)).toBeNull()
    expect(await make().find(sent[1]!.secret)).not.toBeNull()
    // Also when the new email does not go out.
    await make({ send: async () => { throw new Error('mail is down') } }).sendAgain(await as('adam'), open)
    expect(await make().find(sent[1]!.secret)).toBeNull()
    await make({ send: undefined }).sendAgain(await as('adam'), open)
    expect(await make().sendWaiting()).toBe(1)
    expect(await make().find(sent[2]!.secret)).not.toBeNull()
  })

  it('stay when the email fails, and it goes out later, once', async () => {
    const onError = vi.fn()
    const send = vi.fn(async () => { throw new Error('mail is down') })
    const failing = make({ send, onError })
    // Asking again at once sends nothing: the first email can have gone out all the same.
    for (let time = 0; time < 3; time++) expect(await failing.invite(await as('adam'), { email: 'new@example.com', roleKey: 'viewer' })).toMatchObject({ sentAt: null })
    expect(send).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'mail is down' }), expect.objectContaining({ email: 'new@example.com' }))
    expect(await make().sendWaiting()).toBe(0)
    now = new Date(now.getTime() + 3 * 60_000)
    expect(await make().sendWaiting()).toBe(1)
    expect(await make().sendWaiting()).toBe(0)
    expect(sent).toHaveLength(1)
    await expect(make({ send: undefined }).sendWaiting()).rejects.toBeInstanceOf(TypeError)
  })

  it.each([['an error', () => ({ data: null, error: { message: 'no such domain' } })], ['a bad answer', () => new Response(null, { status: 500 })]])('stay when send gives back %s', async (_what, answer) => {
    const onError = vi.fn()
    expect(await make({ send: async () => answer(), onError }).invite(await as('adam'), { email: 'new@example.com', roleKey: 'viewer' })).toMatchObject({ sentAt: null })
    expect(onError).toHaveBeenCalledTimes(1)
    now = new Date(now.getTime() + 3 * 60_000)
    expect(await make({ send: async (email) => { sent.push(email); return { data: { id: '1' }, error: null } } }).sendWaiting()).toBe(1)
    expect(await make().find(sent[0]!.secret)).not.toBeNull()
  })

  it('work as long as the one who invited may give the role, or until somebody else stands behind them', async () => {
    await invite()
    await make({ send: undefined }).invite(await as('adam'), { email: 'waits@example.com', roleKey: 'viewer' })
    const { secret } = sent[0]!
    const nina = { userId: 'nina', email: 'new@example.com' }
    const isOver = async () => {
      expect(await make().find(secret)).toBeNull()
      await expect(make().accept(secret, nina)).rejects.toSatisfy(isInvitationOverError)
    }
    await store.setMemberRole(id, 'adam', 'viewer')
    await isOver()
    await store.setMemberRole(id, 'adam', 'admin')
    expect(await make().find(secret)).not.toBeNull()
    await store.freezeMember(id, 'adam')
    await isOver()
    await store.removeMember(id, 'adam')
    await isOver()
    // Nor does an email go out whose link would open nothing.
    expect(await make().sendWaiting()).toBe(0)
    expect(await memberIds()).not.toContain('nina')

    const waits = (await make().list(await as('olga'))).find(({ email }) => email === 'waits@example.com')!
    await make().sendAgain(await as('olga'), waits.id)
    expect(await make().accept(sent[1]!.secret, { userId: 'walt', email: 'waits@example.com' })).toMatchObject({ roleKey: 'viewer' })
    // The first link works again, and there is no second email.
    expect(await invite('new@example.com', 'viewer', 'olga')).toMatchObject({ invitedBy: 'adam', sentAt: now })
    expect(sent).toHaveLength(2)
    expect(await make().accept(secret, nina)).toMatchObject({ roleKey: 'viewer' })
  })

  it('give no role that can do more by now than the one who invited, and none that is gone', async () => {
    await invite()
    const { secret } = sent[0]!
    for (const changed of [{ ...roles, viewer: ['billing:manage'] }, { owner: roles.owner, admin: roles.admin }]) {
      const later = make({ roles: changed })
      expect(await later.find(secret)).toBeNull()
      await expect(later.accept(secret, { userId: 'nina', email: 'new@example.com' })).rejects.toSatisfy(isInvitationOverError)
    }
    expect(await make().find(secret)).not.toBeNull()
  })

  it('come from members and from the app itself, and from nobody else', async () => {
    const outside = { userId: 'support', tenantId: id, capabilities: roles.owner }
    await expect(make().invite(outside, { email: 'new@example.com', roleKey: 'viewer' })).rejects.toMatchObject(DENIED)
    await make().invite({ ...system, tenantId: id }, { email: 'boss@example.com', roleKey: 'owner' })
    await expect(make().sendAgain(outside, (await make().list(outside))[0]!.id)).rejects.toMatchObject(DENIED)
    // The app itself is no person who is counted.
    expect(limit).not.toHaveBeenCalled()
    expect(await make().accept(sent[0]!.secret, { userId: 'bea', email: 'boss@example.com' })).toMatchObject({ roleKey: 'owner' })
  })

  it('know an address with capital letters and with a plus', async () => {
    await invite('Dan+Work@Example.com')
    await expect(make().accept(sent[0]!.secret, { userId: 'dan', email: 'dan@example.com' })).rejects.toSatisfy(isInvitationAddressError)
    expect(await make().accept(sent[0]!.secret, { userId: 'dan', email: 'dan+WORK@example.com' })).toMatchObject({ userId: 'dan' })
  })

  it('count for each person, whatever team they are for', async () => {
    const other = await store.createTenant({ slug: 'other', name: 'Other', ownerId: 'olga' })
    await invite('a@example.com', 'viewer', 'olga')
    await make().invite(await as('olga', other.id), { email: 'b@example.com', roleKey: 'viewer' })
    expect(limit.mock.calls).toEqual([[{ key: 'olga' }], [{ key: 'olga' }]])
    limit.mockResolvedValue({ success: false })
    await expect(invite('c@example.com')).rejects.toMatchObject({ publicError: { code: 'RATE_LIMITED' } })
    const [open] = await make().list(await as('olga'))
    await expect(make().sendAgain(await as('olga'), open!.id)).rejects.toMatchObject({ publicError: { code: 'RATE_LIMITED' } })
    expect(sent).toHaveLength(2)
    expect(await make().list(await as('olga'))).toEqual([open])
  })

  it('say who is in the team already, and never who has an account', async () => {
    const people = vi.fn(async (ids: readonly string[]) => ids.map((userId) => ({ userId, email: `${userId}@example.com` })))
    const asked = make({ people })
    await expect(asked.invite(await as('adam'), { email: 'Vic@example.com', roleKey: 'viewer' })).rejects.toMatchObject({ name: 'AlreadyMemberError', userId: 'vic' })
    await asked.invite(await as('adam'), { email: 'has-account@example.com', roleKey: 'viewer' })
    // The app is asked for the members of this team, and for nobody else.
    for (const [ids] of people.mock.calls) expect([...ids].sort()).toEqual(['adam', 'olga', 'vic'])
  })

  it('leave a member as they are, let a waiting one in, and keep a frozen one out', async () => {
    await invite('adam@example.com')
    expect(await make().accept(sent[0]!.secret, { userId: 'adam', email: 'adam@example.com' })).toMatchObject({ roleKey: 'admin' })
    expect(await store.getMembership(id, 'adam')).toMatchObject({ roleKey: 'admin' })

    await store.addMember({ tenantId: id, userId: 'pia', roleKey: 'admin', status: 'pending_approval' })
    await invite('pia@example.com')
    expect(await make().accept(sent[1]!.secret, { userId: 'pia', email: 'pia@example.com' })).toMatchObject({ roleKey: 'viewer', status: 'active' })
    expect(await store.getMembership(id, 'pia')).toMatchObject({ roleKey: 'viewer', status: 'active' })

    await store.freezeMember(id, 'vic')
    await invite('vic@example.com')
    await expect(make().accept(sent[2]!.secret, { userId: 'vic', email: 'vic@example.com' })).rejects.toMatchObject({ name: 'MembershipFrozenError' })
    expect(await store.getMembership(id, 'vic')).toMatchObject({ status: 'frozen' })
  })

  it('open no team that is suspended', async () => {
    await invite()
    await store.suspendTenant(id)
    expect(await make().find(sent[0]!.secret)).toBeNull()
    await expect(make().accept(sent[0]!.secret, { userId: 'nina', email: 'new@example.com' })).rejects.toSatisfy(isInvitationOverError)
    expect(await memberIds()).not.toContain('nina')
  })

  it('are saved together with what the app adds, or not at all', async () => {
    const noting = make({ alsoSave: ({ kind, invitation, userId }) => [sql`INSERT INTO notes (line) VALUES (${[kind, invitation.email, userId].join(' ')})`] })
    const breaking = make({ alsoSave: () => [sql`INSERT INTO notes (line) VALUES (NULL)`] })
    const adam = await as('adam')
    await expect(breaking.invite(adam, { email: 'new@example.com', roleKey: 'viewer' })).rejects.toThrow()
    expect(await make().list(adam)).toEqual([])
    expect(sent).toEqual([])

    const { id: open } = await noting.invite(adam, { email: 'new@example.com', roleKey: 'viewer' })
    await noting.invite(adam, { email: 'new@example.com', roleKey: 'admin' })
    await noting.sendAgain(adam, open)
    const { secret } = sent.at(-1)!
    await expect(breaking.accept(secret, { userId: 'nina', email: 'new@example.com' })).rejects.toThrow()
    expect(await memberIds()).not.toContain('nina')
    await noting.accept(secret, { userId: 'nina', email: 'new@example.com' })
    const { id: other } = await noting.invite(adam, { email: 'other@example.com', roleKey: 'viewer' })
    await noting.takeBack(adam, other)
    const notes = await db.execute<{ line: string }>(sql`SELECT line FROM notes`)
    expect(JSON.stringify(notes).match(/[a-z-]+ (?:new|other)@example\.com \w+/g)).toEqual([
      'invited new@example.com adam', 'role-changed new@example.com adam', 'sent-again new@example.com adam', 'accepted new@example.com nina',
      'invited other@example.com adam', 'taken-back other@example.com adam',
    ])
  })

  it('let nobody in when the app has no room, and the link works again when there is', async () => {
    class FullError extends Error { get publicError() { return { code: 'TEAM_FULL', status: 402 } } }
    let seats = 3
    const beforeJoin = vi.fn(async (_tx: unknown, { members: active }: { members: number }) => { if (active >= seats) throw new FullError() })
    const full = make({ beforeJoin })
    await invite()
    const { secret } = sent[0]!, nina = { userId: 'nina', email: 'new@example.com' }
    await expect(full.accept(secret, nina)).rejects.toBeInstanceOf(FullError)
    // Not with toHaveBeenLastCalledWith: it looks into the transaction, and that has ended.
    expect(beforeJoin.mock.lastCall![1]).toEqual({ tenantId: id, userId: 'nina', roleKey: 'viewer', members: 3 })
    expect(await store.getMembership(id, 'nina')).toBeNull()
    seats = 4
    expect(await full.accept(secret, nina)).toMatchObject({ status: 'active' })

    // Somebody who is in already takes no other seat, and somebody who waits does.
    beforeJoin.mockClear()
    await invite('vic@example.com')
    expect(await full.accept(sent[1]!.secret, { userId: 'vic', email: 'vic@example.com' })).toMatchObject({ status: 'active' })
    expect(beforeJoin).not.toHaveBeenCalled()
    await store.addMember({ tenantId: id, userId: 'pia', roleKey: 'viewer', status: 'pending_approval' })
    await invite('pia@example.com')
    await expect(full.accept(sent[2]!.secret, { userId: 'pia', email: 'pia@example.com' })).rejects.toBeInstanceOf(FullError)
    expect(await store.getMembership(id, 'pia')).toMatchObject({ status: 'pending_approval' })
  })

  it('give the last seat to only one of two people', async () => {
    const full = make({ beforeJoin: (_tx, { members: active }) => { if (active >= 4) throw new Error('full') } })
    await invite('a@example.com')
    await invite('b@example.com')
    const both = await Promise.allSettled(['a', 'b'].map((name, at) => full.accept(sent[at]!.secret, { userId: name, email: `${name}@example.com` })))
    expect(both.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(await store.listMembers(id)).toHaveLength(4)
  })

  it('work with roles that are in the same database', async () => {
    await invite()
    const inDatabase = make({ roles: { resolveCapabilities: async ({ roleKey }) => {
      await db.execute(sql`SELECT 1`)
      return roles[roleKey as keyof typeof roles] ?? []
    } } })
    const adam = await as('adam')
    const { id: open } = await inDatabase.invite(adam, { email: 'new@example.com', roleKey: 'admin' })
    await inDatabase.sendAgain(adam, open)
    await inDatabase.takeBack(adam, open)
    expect(await inDatabase.list(adam)).toEqual([])
  }, 10_000)
})

it('are saved in the transaction of the app, and the email goes out after it', async () => {
  const { db, stop } = await postgres()
  try {
    await pushSchema(db)
    const { id } = await dbTenants(db).createTenant({ slug: 'acme', name: 'Acme', ownerId: 'olga' })
    const olga = { userId: 'olga', tenantId: id, capabilities: roles.owner }
    const options = { roles, manage: 'members:manage', rateLimit: { limit: async () => ({ success: true }) } }
    const send = vi.fn(async () => undefined)
    const inOne = (breaks: boolean) => db.transaction(async (tx) => {
      await createInvitations({ ...options, db: tx }).invite(olga, { email: 'new@example.com', roleKey: 'viewer' })
      if (breaks) throw new Error('something else went wrong')
    })
    const invited = createInvitations({ ...options, db, send })
    await expect(inOne(true)).rejects.toThrow('something else went wrong')
    expect(await invited.sendWaiting()).toBe(0)
    await inOne(false)
    expect(await invited.sendWaiting()).toBe(1)
    expect(send).toHaveBeenCalledTimes(1)
  } finally {
    await stop()
  }
}, 60_000)

it('give beforeJoin the open transaction, also in one of the app', async () => {
  const { db, stop } = await postgres()
  try {
    await pushSchema(db)
    const { id } = await dbTenants(db).createTenant({ slug: 'acme', name: 'Acme', ownerId: 'olga' })
    const olga = { userId: 'olga', tenantId: id, capabilities: roles.owner }
    const secrets: string[] = []
    const seen: unknown[] = []
    const options: Omit<InvitationsOptions<typeof schema>, 'db'> = {
      roles, manage: 'members:manage', rateLimit: { limit: async () => ({ success: true }) }, send: async ({ secret }) => { secrets.push(secret) },
      // What `plans.assertRoom` of @openprim/entitlements does with it: a lock works only in an open transaction.
      async beforeJoin(tx, { tenantId, members: active }) {
        await lock(tx, `seats:${tenantId}`)
        seen.push([active, (await tx.select().from(members).where(eq(members.tenantId, tenantId))).length])
      },
    }
    const invited = createInvitations({ ...options, db })
    for (const name of ['a', 'b']) await invited.invite(olga, { email: `${name}@example.com`, roleKey: 'viewer' })
    await invited.accept(secrets[0]!, { userId: 'a', email: 'a@example.com' })
    await db.transaction((tx) => createInvitations({ ...options, db: tx }).accept(secrets[1]!, { userId: 'b', email: 'b@example.com' }))
    expect(seen).toEqual([[1, 1], [2, 2]])
    expect(await dbTenants(db).listMembers(id)).toHaveLength(3)
  } finally {
    await stop()
  }
}, 60_000)

it('wait a minute for an email and not longer', async () => {
  const { db, stop } = await postgres()
  try {
    await pushSchema(db)
    const { id } = await dbTenants(db).createTenant({ slug: 'acme', name: 'Acme', ownerId: 'olga' })
    let started = () => {}
    const sending = new Promise<void>((resolve) => { started = resolve })
    const onError = vi.fn()
    const invited = createInvitations({
      db, roles, manage: 'members:manage', rateLimit: { limit: async () => ({ success: true }) }, onError,
      send: () => { started(); return new Promise(() => {}) },
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const inviting = invited.invite({ userId: 'olga', tenantId: id, capabilities: roles.owner }, { email: 'new@example.com', roleKey: 'viewer' })
    await sending
    await vi.advanceTimersByTimeAsync(60_000)
    vi.useRealTimers()
    expect(await inviting).toMatchObject({ sentAt: null })
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'send took longer than a minute' }), expect.anything())
  } finally {
    vi.useRealTimers()
    await stop()
  }
}, 60_000)
