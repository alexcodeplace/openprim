/**
 * Invitations to a team by email. The link works once, for the account that has this address, and it signs nobody in. The email is yours: the
 * package calls `send` once for each invitation, and again when that failed.
 */
import type { PostgresTransaction, Querier } from '@openprim/db'
import type { PortableQuerier } from '@openprim/db/d1'
import { createInTurn, isD1Client } from '@openprim/db/locking'
import { writeOnce, type PlannedWrite } from '@openprim/db/one-write'
import { assertCan, can, PermissionDeniedError, type Actor } from '@openprim/util/actor'
import { sha256 } from '@openprim/util/crypto'
import { RateLimitedError, type RateLimit } from '@openprim/util/rate-limit'
import { generateOpaqueToken } from '@openprim/util/tokens'
import { and, asc, eq, gt, isNull, lte, notExists, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import { AlreadyMemberError, MembershipFrozenError, type BeforeJoin, type Membership } from '../index.js'
import { mayExist } from '../roles.js'
import { createRoleRules, teamOf, type People, type RoleRuleOptions } from '../role-rules.js'
import { activeIs, countActive, holdTeam } from '../store-db/hold.js'
import { pushSchema as pushTeams } from '../store-db/migrate.js'
import { members, tenants, type TenantSchema } from '../store-db/schema.js'
import { InvitationAddressError, InvitationEmailError, InvitationNotFoundError, InvitationOverError } from './errors.js'
import { invitations, invitationsCreationSql, invitationsD1Sql, type InvitationsSchema } from './schema.js'

export type { Actor } from '@openprim/util/actor'
export type { BeforeJoin, Joining } from '../index.js'
export type { People, RoleRuleOptions } from '../role-rules.js'
export {
  InvitationAddressError, InvitationEmailError, InvitationNotFoundError, InvitationOverError,
  isInvitationAddressError, isInvitationEmailError, isInvitationNotFoundError, isInvitationOverError,
} from './errors.js'
export { invitations, invitationsD1Sql, invitationsSchema, type InvitationsSchema } from './schema.js'

/**
 * Creates the table if it doesn't exist, and those of `@openprim/tenancy/store-db`, on Postgres or D1. With Drizzle Kit, export `invitations` from
 * your schema file instead, beside `tenants` and `members`.
 */
export async function pushSchema<S extends InvitationsSchema>(db: PortableQuerier<S>): Promise<void> {
  await pushTeams(db as unknown as PortableQuerier<TenantSchema>)
  const statements = isD1Client(db) ? invitationsD1Sql().map((statement) => sql.raw(statement)) : invitationsCreationSql().map((statement) => createInTurn(statement))
  for (const statement of statements) await (db as Querier<S>).execute(statement)
}

export type Invitation = {
  id: string
  tenantId: string
  /** In small letters. */
  email: string
  roleKey: string
  /** The user who invited them. */
  invitedBy: string
  createdAt: Date
  expiresAt: Date
  /** When the last email went out. Null while it is still on its way. */
  sentAt: Date | null
}

export type InvitationTeam = { id: string; slug: string; name: string }

export type InvitationEmail = {
  invitation: Invitation
  team: InvitationTeam
  /** Belongs into the link, behind a `#`, so that it stays out of logs. It is new in every email, and only the newest one works. */
  secret: string
}

export type InvitationChange = {
  kind: 'invited' | 'role-changed' | 'sent-again' | 'taken-back' | 'accepted'
  invitation: Invitation
  /** Who did it. For `accepted`, the one who came in. */
  userId: string
}

export type InvitationsOptions<S extends Record<string, unknown> = InvitationsSchema> = RoleRuleOptions & {
  /** Your Postgres, a transaction of it at read committed, or a D1 client. */
  db: PortableQuerier<S>
  /**
   * Sends the email. When it throws, gives back an `error` or a `Response` that is not ok, or takes longer than a minute, the invitation stays, and
   * `sendWaiting` tries again. Leave it out in a transaction, because an email can't be undone: `sendWaiting` sends it afterwards.
   */
  send?: (email: InvitationEmail) => Promise<unknown>
  /** How many emails one person may send, whatever team they do it in, because anybody can make more teams: `dbRateLimit` of `@openprim/db/rate-limit`. The `system` is not counted. */
  rateLimit: RateLimit
  /**
   * The emails of your users, so that `invite` can say that somebody is in the team already. Whether an address has an account in your app
   * is never said: only the members of this team are looked at.
   */
  people?: People<{ userId: string; email?: string | null }>
  /**
   * What is saved together with a change, such as an entry in your log. It gives queries that have not run yet, and may be asked twice, so it does
   * nothing else: `(change, db) => [auditStatement(db, …)]`.
   */
  alsoSave?: (change: InvitationChange, db: PortableQuerier<S>) => readonly SQLWrapper[] | Promise<readonly SQLWrapper[]>
  /**
   * Whether there is room for one more, asked when somebody accepts. When it throws, they are not in the team, `accept` throws your error, and the
   * link still works. It isn't asked for somebody who is an active member already. Give the same one to `createMembers`.
   */
  beforeJoin?: BeforeJoin<S>
  /** How long a link works. 7 unless you say otherwise. */
  days?: number
  /** Gets why an email did not go out. `console.error` unless you say otherwise. */
  onError?: (error: unknown, invitation: Invitation) => void
  now?: () => Date
}

/** Who accepts: the user who is signed in, with an address that they have confirmed. */
export type InvitedUser = { userId: string } & (
  | { email: string }
  /** Whoever has the link may come in, with any account. An invitation that was passed on works for a stranger, too. */
  | { anyAddress: true }
)

export type Invitations = {
  /**
   * Invites somebody by email. When the email does not go out, the invitation is there with `sentAt: null`. For an address with an open invitation
   * there is no second one: it gets the new role, and no other email. Throws `AlreadyMemberError` for a member, if you gave `people`.
   *
   * It works as long as the one who invited is an active member who may give this role. Your own code can invite with `{ ...system, tenantId }`.
   */
  invite(actor: Actor, input: { email: string; roleKey: string }): Promise<Invitation>
  /** The open ones of this team, the oldest first. */
  list(actor: Actor): Promise<Invitation[]>
  /** Sends another email. It works for the full time again, the link before ends, and it rests on the rights of this person from now on. */
  sendAgain(actor: Actor, id: string): Promise<Invitation>
  /** The link ends at once. */
  takeBack(actor: Actor, id: string): Promise<void>
  /**
   * What the page behind the link shows, for somebody who may not have an account yet. Null when it does not work any more. Then let them sign in,
   * or sign up with `email`, and call `accept`. Never sign somebody in because they have the link: it can have been passed on.
   */
  find(secret: string): Promise<{ email: string; roleKey: string; team: InvitationTeam; expiresAt: Date } | null>
  /**
   * Lets the signed-in user into the team. `email` is the confirmed address of their account, and never the one that `find` gives. Throws
   * `InvitationAddressError` when another address was invited, and the link still works then. A member stays what they are, and somebody who is
   * frozen stays out.
   */
  accept(secret: string, user: InvitedUser): Promise<Membership>
  /** Sends the emails that have not gone out, for a timer. Returns how many it sent. */
  sendWaiting(): Promise<number>
}

/** One bare address. A name in front of it or a list would be another key for the same mailbox. */
const BARE_ADDRESS = /^[^\s<>,;:"()[\]\\@]+@[^\s<>,;:"()[\]\\@]+$/
const bare = (email: unknown): string | null => {
  const address = typeof email === 'string' ? email.trim().toLowerCase() : ''
  return address.length <= 254 && BARE_ADDRESS.test(address) ? address : null
}

/** Somebody changed the invitation since its role was checked. */
const AGAIN = Symbol('again')
const ATTEMPTS = 5

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
/** After this time, an email counts as cut off, and another server may send it. */
const CLAIM = 5 * MINUTE
const BATCH = 100
/** No role has this, so whoever may do it is the `system`. */
const ANYTHING = '@openprim/tenancy: what only the system may do'

/** Mail services that give back what went wrong, and do not throw it: the library of Resend, and `fetch`. */
const hasFailed = (answer: unknown): boolean =>
  typeof answer === 'object' && answer !== null && (('error' in answer && Boolean(answer.error)) || ('ok' in answer && answer.ok === false))

/** The email itself can't be stopped, but nobody waits for it for ever. */
async function inAMinute<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([work, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('send took longer than a minute')), MINUTE) })])
  } finally {
    clearTimeout(timer)
  }
}

type Row = typeof invitations.$inferSelect
type Change<T> = { checks: SQL[]; writes: SQLWrapper[]; result: T; tells?: InvitationChange }
const toInvitation = ({ id, tenantId, email, roleKey, invitedBy, createdAt, expiresAt, sentAt }: Row): Invitation =>
  ({ id, tenantId, email, roleKey, invitedBy, createdAt, expiresAt, sentAt })

export function createInvitations<S extends Record<string, unknown> = InvitationsSchema>(options: InvitationsOptions<S>): Invitations {
  const { db: client, send, rateLimit, people, alsoSave, beforeJoin, days = 7, now = () => new Date(), onError = (error) => { console.error('an invitation was not sent', error) } } = options
  if (!(days > 0)) throw new TypeError('days has to be more than 0')
  const { assertHolds, assertMayGive, mayGive } = createRoleRules(options)
  const isD1 = isD1Client(client)
  // The queries mean the same on Postgres and D1, so they are written once, with the types of PostgreSQL.
  const on = (from: unknown) => from as Querier<InvitationsSchema>
  const db = on(client)
  const inDays = (from: Date) => new Date(from.getTime() + days * DAY)
  const isOpen = () => gt(invitations.expiresAt, now())

  /**
   * Reads and writes as one step. On Postgres, whoever changes this team waits, the same as in `dbTenants`, and with `update` whoever adds a member,
   * too. On D1, `checks` are a part of the batch.
   */
  const change = <T>(tenantId: string, plan: (reader: Querier<InvitationsSchema>) => Promise<Change<T>>, strength: 'no key update' | 'update' = 'no key update'): Promise<T> =>
    writeOnce(client, {}, async (reader): Promise<PlannedWrite<T>> => {
      if (!isD1) await holdTeam(on(reader), tenantId, strength)
      const { checks, writes, result, tells } = await plan(on(reader))
      return { checks, writes: [...writes, ...(tells && alsoSave ? await alsoSave(tells, reader as unknown as PortableQuerier<S>) : [])], result }
    })
  const isStill = ({ id, roleKey }: Row) => sql`EXISTS (SELECT 1 FROM tenancy_invitations WHERE id = ${id} AND role_key = ${roleKey})`

  async function find(from: Querier<InvitationsSchema>, where: SQL | undefined): Promise<Row | undefined> {
    const [row] = await from.select().from(invitations).where(and(where, isOpen())).limit(1)
    return row
  }

  /**
   * The member whose rights an invitation rests on, as they are now, or null for one of the app itself. Undefined when they are gone, frozen, or
   * may not give this role any more: then it does not work until somebody else sends it again.
   */
  async function voucherOf({ tenantId, roleKey, vouchedBy }: Pick<Row, 'tenantId' | 'roleKey' | 'vouchedBy'>): Promise<{ userId: string; tenantId: string; roleKey: string } | null | undefined> {
    if (vouchedBy === null) return mayExist(options.roles, roleKey) ? null : undefined
    const [member] = await db.select({ userId: members.userId, tenantId: members.tenantId, roleKey: members.roleKey }).from(members)
      .where(and(eq(members.tenantId, tenantId), eq(members.userId, vouchedBy), eq(members.status, 'active')))
    return member && await mayGive(member, roleKey) ? member : undefined
  }

  /** What is saved as `vouchedBy` when this person invites. Only a member can, or the app itself. */
  async function vouch(actor: Actor, tenantId: string, roleKey: string): Promise<string | null> {
    if (can(actor, ANYTHING)) return null
    if (!(await voucherOf({ tenantId, roleKey, vouchedBy: actor.userId }))) throw new PermissionDeniedError(options.manage)
    return actor.userId
  }

  async function activeTeam(tenantId: string): Promise<InvitationTeam | undefined> {
    const [team] = await db.select({ id: tenants.id, slug: tenants.slug, name: tenants.name }).from(tenants).where(and(eq(tenants.id, tenantId), eq(tenants.status, 'active')))
    return team
  }

  /** The app itself is no person, and all teams together would use up its number. */
  async function countEmail(actor: Actor): Promise<void> {
    if (!can(actor, ANYTHING) && !(await rateLimit.limit({ key: actor.userId })).success) throw new RateLimitedError()
  }

  async function assertNoMember(tenantId: string, email: string): Promise<void> {
    if (!people) return
    const ids = (await db.select({ userId: members.userId }).from(members).where(eq(members.tenantId, tenantId))).map(({ userId }) => userId)
    const known = (await people(ids)).find((person) => person && ids.includes(person.userId) && bare(person.email) === email)
    if (known) throw new AlreadyMemberError('already a member', tenantId, known.userId)
  }

  /** Sends the email of an invitation, unless it has gone out, another server is sending it, or it failed a moment ago. */
  async function deliver(id: string): Promise<Row | undefined> {
    if (!send) return undefined
    const secret = generateOpaqueToken(), secretHash = await sha256(secret), at = now()
    // The new link counts before the email goes out. So whatever becomes of this call, a link that somebody gets is the newest one.
    const [row] = await db.update(invitations).set({ secretHash, claimedUntil: new Date(at.getTime() + CLAIM), tries: sql`${invitations.tries} + 1` })
      .where(and(eq(invitations.id, id), isNull(invitations.sentAt), lte(invitations.nextTryAt, at), isOpen(), or(isNull(invitations.claimedUntil), lte(invitations.claimedUntil, at)))).returning()
    if (!row) return undefined
    const mine = and(eq(invitations.id, id), eq(invitations.secretHash, secretHash))
    const later = async () => {
      // 2, 4, 8 minutes and so on, and never longer than a day.
      const pause = Math.min(2 ** Math.min(row.tries, 11) * MINUTE, DAY)
      await db.update(invitations).set({ claimedUntil: null, nextTryAt: new Date(at.getTime() + pause) }).where(mine)
    }
    try {
      const team = await activeTeam(row.tenantId)
      if (!team || await voucherOf(row) === undefined) {
        // Its link would open nothing.
        await later()
        return undefined
      }
      const answer = await inAMinute(send({ invitation: toInvitation(row), team, secret }))
      if (hasFailed(answer)) throw new Error('send gave back an error', { cause: answer })
    } catch (error) {
      await later()
      onError(error, toInvitation(row))
      return undefined
    }
    const [sent] = await db.update(invitations).set({ claimedUntil: null, sentAt: now() }).where(mine).returning()
    return sent
  }
  const withEmail = async (row: Row): Promise<Invitation> => toInvitation(row.sentAt ? row : await deliver(row.id) ?? row)

  /** What a role may do can be in the database of the app, so it is looked up before the transaction. When the role changed since then, again. */
  async function untilSame<T>(attempt: () => Promise<T | typeof AGAIN>): Promise<T> {
    for (let left = ATTEMPTS; left > 0; left--) {
      const result = await attempt()
      if (result !== AGAIN) return result
    }
    throw new Error('this invitation changes all the time')
  }

  /** One of this team that this person may change. */
  async function open(actor: Actor, id: string): Promise<Row> {
    const tenantId = teamOf(actor, options.manage)
    assertCan(actor, options.manage)
    // An ID that is missing belongs to none, and not every database can look for it.
    const row = typeof id === 'string' ? await find(db, and(eq(invitations.id, id), eq(invitations.tenantId, tenantId))) : undefined
    if (!row) throw new InvitationNotFoundError(id)
    await assertHolds(actor, row.roleKey)
    return row
  }

  const changeOpen = <T>(actor: Actor, id: string, plan: (from: Querier<InvitationsSchema>, row: Row) => Omit<Change<T>, 'checks'>): Promise<T> =>
    untilSame(async () => {
      const checked = await open(actor, id)
      return change<T | typeof AGAIN>(checked.tenantId, async (from) => {
        const row = await find(from, eq(invitations.id, id))
        if (!row) throw new InvitationNotFoundError(id)
        return row.roleKey === checked.roleKey ? { checks: [isStill(row)], ...plan(from, row) } : { checks: [], writes: [], result: AGAIN }
      })
    })

  return {
    async invite(actor, { email: given, roleKey }) {
      await assertMayGive(actor, roleKey)
      const tenantId = teamOf(actor, options.manage), email = bare(given)
      if (!email) throw new InvitationEmailError()
      const vouchedBy = await vouch(actor, tenantId, roleKey)
      await assertNoMember(tenantId, email)
      const openOne = () => and(eq(invitations.tenantId, tenantId), eq(invitations.email, email), isOpen())
      let counted = false
      return withEmail(await untilSame(async () => {
        const checked = await find(db, openOne())
        if (checked) await assertHolds(actor, checked.roleKey)
        else if (!counted) {
          await countEmail(actor)
          counted = true
        }
        const stays = checked !== undefined && checked.roleKey === roleKey && await voucherOf(checked) !== undefined
        return change<Row | typeof AGAIN>(tenantId, async (from) => {
          const known = await find(from, openOne())
          if (known?.roleKey !== checked?.roleKey) return { checks: [], writes: [], result: AGAIN }
          if (known) {
            if (stays) return { checks: [], writes: [], result: known }
            const changed = { ...known, roleKey, vouchedBy }
            return {
              checks: [isStill(known)],
              writes: [from.update(invitations).set({ roleKey, vouchedBy }).where(eq(invitations.id, known.id))],
              result: changed,
              ...(known.roleKey === roleKey ? {} : { tells: { kind: 'role-changed' as const, invitation: toInvitation(changed), userId: actor.userId } }),
            }
          }
          const at = now()
          const row: Row = {
            id: crypto.randomUUID(), tenantId, email, roleKey, invitedBy: actor.userId, vouchedBy, createdAt: at, expiresAt: inDays(at),
            secretHash: null, sentAt: null, claimedUntil: null, tries: 0, nextTryAt: at,
          }
          return {
            checks: [notExists(from.select({ id: invitations.id }).from(invitations).where(openOne()))],
            // Those of this team that are over go now.
            writes: [from.delete(invitations).where(and(eq(invitations.tenantId, tenantId), lte(invitations.expiresAt, at))), from.insert(invitations).values(row)],
            result: row,
            tells: { kind: 'invited', invitation: toInvitation(row), userId: actor.userId },
          }
        })
      }))
    },

    async list(actor) {
      const tenantId = teamOf(actor, options.manage)
      assertCan(actor, options.manage)
      return (await db.select().from(invitations).where(and(eq(invitations.tenantId, tenantId), isOpen())).orderBy(asc(invitations.createdAt), asc(invitations.id))).map(toInvitation)
    },

    async sendAgain(actor, id) {
      const { tenantId, roleKey } = await open(actor, id)
      const vouchedBy = await vouch(actor, tenantId, roleKey)
      await countEmail(actor)
      return withEmail(await changeOpen(actor, id, (from, row) => {
        const at = now()
        // The link before ends here, also when the new email never goes out. An email that is on its way at this moment counts no more.
        const again = { vouchedBy, secretHash: null, sentAt: null, claimedUntil: null, expiresAt: inDays(at), tries: 0, nextTryAt: at }
        return {
          writes: [from.update(invitations).set(again).where(eq(invitations.id, id))],
          result: { ...row, ...again },
          tells: { kind: 'sent-again', invitation: toInvitation({ ...row, ...again }), userId: actor.userId },
        }
      }))
    },

    takeBack: async (actor, id) => changeOpen(actor, id, (from, row) => ({
      writes: [from.delete(invitations).where(eq(invitations.id, id))],
      result: undefined,
      tells: { kind: 'taken-back', invitation: toInvitation(row), userId: actor.userId },
    })),

    async find(secret) {
      if (typeof secret !== 'string' || !secret) return null
      const row = await find(db, eq(invitations.secretHash, await sha256(secret)))
      const team = row && await activeTeam(row.tenantId)
      return row && team && await voucherOf(row) !== undefined ? { email: row.email, roleKey: row.roleKey, team, expiresAt: row.expiresAt } : null
    },

    async accept(secret, user) {
      const { userId } = user
      if (typeof userId !== 'string' || !userId.trim()) throw new TypeError('userId must not be empty')
      const secretHash = typeof secret === 'string' && secret ? await sha256(secret) : null
      const byLink = secretHash === null ? undefined : eq(invitations.secretHash, secretHash)
      return untilSame(async () => {
        const first = byLink && await find(db, byLink)
        const voucher = first && await voucherOf(first)
        if (!first || voucher === undefined) throw new InvitationOverError()
        const { tenantId, roleKey } = first
        return change<Membership | typeof AGAIN>(tenantId, async (from) => {
          const [team] = await from.select({ id: tenants.id }).from(tenants).where(and(eq(tenants.id, tenantId), eq(tenants.status, 'active')))
          // Again, because another click can have been faster.
          const row = await find(from, byLink)
          if (!row || !team) throw new InvitationOverError()
          if (!('anyAddress' in user && user.anyAddress === true) && bare('email' in user ? user.email : null) !== row.email) throw new InvitationAddressError()
          const vouches = voucher && and(eq(members.tenantId, tenantId), eq(members.userId, voucher.userId), eq(members.roleKey, voucher.roleKey), eq(members.status, 'active'))
          const stillVouches = !vouches || (await from.select({ userId: members.userId }).from(members).where(vouches)).length > 0
          if (row.roleKey !== roleKey || row.vouchedBy !== first.vouchedBy || !stillVouches) return { checks: [], writes: [], result: AGAIN }

          const isMember = and(eq(members.tenantId, tenantId), eq(members.userId, userId))!
          const [known] = await from.select().from(members).where(isMember)
          if (known?.status === 'frozen') throw new MembershipFrozenError('this member is frozen', tenantId, userId)
          const joined: Membership = { tenantId, userId, roleKey, status: 'active' }
          const active = beforeJoin && known?.status !== 'active' ? await countActive(from, tenantId) : undefined
          if (active !== undefined) await beforeJoin!(from as unknown as PostgresTransaction<S>, { tenantId, userId, roleKey, members: active })
          const member = sql`SELECT 1 FROM tenancy_members WHERE tenant_id = ${tenantId} AND user_id = ${userId}`
          return {
            checks: [
              sql`EXISTS (SELECT 1 FROM tenancy_invitations WHERE id = ${row.id} AND role_key = ${roleKey} AND secret_hash = ${secretHash} AND coalesce(vouched_by, '') = ${row.vouchedBy ?? ''})`,
              sql`EXISTS (SELECT 1 FROM tenancy_tenants WHERE id = ${tenantId} AND status = 'active')`,
              known ? sql`EXISTS (${member} AND status = ${known.status})` : sql`NOT EXISTS (${member})`,
              ...(voucher ? [sql`EXISTS (SELECT 1 FROM tenancy_members WHERE tenant_id = ${tenantId} AND user_id = ${voucher.userId} AND role_key = ${voucher.roleKey} AND status = 'active')`] : []),
              ...(active === undefined ? [] : [activeIs(tenantId, active)]),
            ],
            writes: [
              from.delete(invitations).where(eq(invitations.id, row.id)),
              ...(!known ? [from.insert(members).values(joined)]
                : known.status === 'active' ? [] : [from.update(members).set({ status: 'active', roleKey }).where(and(isMember, eq(members.status, known.status)))]),
            ],
            result: known?.status === 'active' ? { tenantId, userId, roleKey: known.roleKey, status: 'active' } : joined,
            tells: { kind: 'accepted', invitation: toInvitation(row), userId },
          }
          // Nobody is added to the team until this is saved, so whoever is a member by now was found above.
        }, 'update')
      })
    },

    async sendWaiting() {
      if (!send) throw new TypeError('createInvitations needs send for this')
      const at = now()
      const due = await db.select({ id: invitations.id }).from(invitations)
        .where(and(isNull(invitations.sentAt), lte(invitations.nextTryAt, at), isOpen(), or(isNull(invitations.claimedUntil), lte(invitations.claimedUntil, at))))
        .orderBy(asc(invitations.nextTryAt)).limit(BATCH)
      let sent = 0
      for (const { id } of due) if (await deliver(id)) sent += 1
      return sent
    },
  }
}
