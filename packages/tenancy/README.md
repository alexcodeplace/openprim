# @openprim/tenancy

Teams, their members and what each role may do, in your own Postgres or Cloudflare D1. `teams.can(teamId, userId, 'projects:write')` answers in front of a route, and for Postgres there's row-level security to keep the rows of each customer apart.

More on the package page: [openprim.net/packages/tenancy](https://openprim.net/packages/tenancy)

```sh
npm install @openprim/tenancy @openprim/db drizzle-orm
```

```ts
import { createTenancy } from '@openprim/tenancy'
import { dbTenants, pushSchema } from '@openprim/tenancy/store-db'

await pushSchema(db) // creates the two tables, once
const store = dbTenants(db)
const roles = { owner: ['members:manage', 'projects:read', 'projects:write'], viewer: ['projects:read'] }
const teams = createTenancy({ store, roles })

const acme = await teams.createTenant({ slug: 'acme', name: 'Acme', ownerId: 'ann' })
await teams.addMember({ tenantId: acme.id, userId: 'bob', roleKey: 'viewer', status: 'active' })

await teams.can(acme.id, 'ann', 'projects:write') // true
await teams.can(acme.id, 'bob', 'projects:write') // false
await teams.can(acme.id, 'eve', 'projects:read') // false

const actor = await teams.actor(acme.id, 'ann') // { userId: 'ann', tenantId: acme.id, capabilities: ['members:manage', 'projects:read', 'projects:write'] }
```

Every other package takes `actor` as the one who does something. With [`@openprim/auth`](https://www.npmjs.com/package/@openprim/auth), the
sign-in says who it is and the team says what they may do:

```ts
const { userId } = await auth.require(request, 'user', answer)
const actor = await teams.actor(teamId, userId) // nothing for strangers, frozen members and teams that are not active
```

`roles` lists everything that each role may do. The `roles` of `@openprim/auth` are different: there each role says what it adds to the ones before it.

[Teams, roles and permissions with Hono and Drizzle](https://openprim.net/guides/teams-roles-permissions-hono-drizzle) puts the check in front of the routes of an app.

`db` is your Postgres database from `@openprim/db`, or a client for Cloudflare D1: `d1(env.DB, tenantSchema)`. Whoever creates a team is its first member, with the role `owner`. Call it
something else with `dbTenants(db, { ownerRole: 'admin' })`. A slug that is taken throws `SlugTakenError`, and adding somebody twice
throws `AlreadyMemberError`. The last active owner can't be removed, frozen or given another role: that throws `LastOwnerError`.

These calls don't ask who makes them. For the page on which people change their team, take the ones below, which do.

In a transaction of yours, `dbTenants(tx)` saves its changes together with yours, or none of them. Leave it at `read committed`, which is what Postgres does by
itself: at another level, two owners could leave at once, so most changes of members throw there. D1 has no transactions.

## The page of a team

```ts
import { createMembers } from '@openprim/tenancy/members'

const members = createMembers({
  store, roles, // the same as above
  manage: 'members:manage', // what somebody needs to change the members
  people: (ids) => Promise.all(ids.map((userId) => auth.getUser({ userId }))), // names and emails, from wherever you keep them
})

const actor = await teams.actor(teamId, signedInUserId)
await members.list(actor) // [{ userId, roleKey, status, person }]
await members.add(actor, { userId: 'eva', roleKey: 'viewer' }) // for a user ID that you know. Others get an invitation
await members.setRole(actor, 'bob', 'viewer')
await members.remove(actor, 'bob')
await members.handOver(actor, 'cat', { leave: true }) // cat is the owner now, and the one before is gone

await members.teamsOf(signedInUserId) // [{ id, slug, name, ownerId, roleKey }], for a menu
```

- Nobody gives a role that can do more than they can themselves, or changes a member who can. Nobody changes themselves. Both throw
  `PermissionDeniedError`, and a role that you don't have throws `UnknownRoleError`. When somebody else changes the member at the same moment, it is
  a `MemberChangedError`, a 409.
- `freeze`, `unfreeze` and `approve` follow the same rules. `leave(actor)` is for everybody, except the last owner and members who are frozen.
- With `handOver`, the owner gets another role, `{ roleKey: 'viewer' }`, or leaves. It is one step, so the team always has an owner. The new one
  has to be an active member.
- `assertMayGive(actor, roleKey)` and `assertMayChange(actor, userId, roleKey)` are the rules alone, for calls of your own.
- **`add` asks nobody, and the team then sees the name and email of that person.** So take the user ID from your own data, such as the directory of a company, and
  never from the request. Everybody else gets an invitation.
- Give `suspendTenant` a permission of its own.
- `alsoSave: (change, db) => [auditStatement(db, …)]` saves an entry in your log together with every change, or neither. `change` is `{ kind, member, userId }`, and
  `auditStatement` is from `@openprim/audit`. A call that changes nothing saves no entry.

### Only as many members as the plan allows

`beforeJoin` is asked before somebody becomes an active member, in the transaction that saves them. When it throws, they are not in, and your visitor gets your
error. Give the same function to `createMembers` and `createInvitations`:

```ts
import type { BeforeJoin } from '@openprim/tenancy/members'

// `schema` is the one of your database, and `plans` is from definePlans of @openprim/entitlements/plans
const beforeJoin: BeforeJoin<typeof schema> = (tx, { tenantId, members }) => plans.assertRoom(tx, tenantId, 'seats', async () => members)

const members = createMembers({ store, roles, manage: 'members:manage', beforeJoin })
const invitations = createInvitations({ db, roles, manage: 'members:manage', rateLimit, send, beforeJoin })
```

- `members` is how many active members there are now. Nobody else gets in until this one is saved, so two people can't take the last seat.
- It is asked by `accept`, `add`, `approve` and `unfreeze`, and not for somebody who is active already. After a refused `accept`, the link still works.
- Ask the database with `tx`, and with nothing else: another client can wait for ever there. D1 has no transactions, so `tx` is your client, and the function runs again when
  somebody else was faster. `@openprim/entitlements` needs Postgres.
- `teams.addMember`, `approveMember` and `unfreezeMember` don't ask it, as they ask nobody else.

## Invitations

```ts
import { dbRateLimit, pushSchema as pushRateLimits } from '@openprim/db/rate-limit'
import { createInvitations, pushSchema as pushInvitations } from '@openprim/tenancy/invitations'

await pushInvitations(db) // creates the table, once
await pushRateLimits(db)
const invitations = createInvitations({
  db, roles, manage: 'members:manage',
  rateLimit: dbRateLimit(db, { name: 'invitations', limit: 20, seconds: 86_400 }), // for each person
  send: ({ invitation, team, secret }) => sendEmail({
    to: invitation.email,
    subject: `Join ${team.name}`,
    text: `https://app.example.com/invitation#${secret}`,
  }),
})

await invitations.invite(actor, { email: 'dan@example.com', roleKey: 'viewer' })
await invitations.list(actor) // the open ones

// The page behind the link:
await invitations.find(secret) // { email, roleKey, team, expiresAt }, or null
await invitations.accept(secret, { userId, email }) // the user who is signed in, and dan is in the team
```

- **The link signs nobody in,** because somebody can have passed it on. Whoever has an account signs in as always. Whoever has none signs up as
  always, and confirms the address. Then call `accept`.
- **`email` is the confirmed address of the account that is signed in.** Don't take the one from `find`: it would always fit. For another address, `accept`
  throws `InvitationAddressError`, and the link still works. With `{ userId, anyAddress: true }`, everybody who has the link can come in.
- A link works once and for 7 days, or as many `days` as you say. The database keeps only its hash. The `#` keeps it out of the logs of your server.
- `takeBack(actor, id)` ends it. `sendAgain(actor, id)` sends a new link and ends the one before.
- For an address with an open invitation, `invite` changes the role and sends no second email.
- **An invitation works as long as the one who made it is an active member who may give this role.** When they leave, are frozen or get a lower role, it opens
  nothing. It stays in the list, and works again when another member calls `sendAgain`, or `invite` with the same address.
- Your own code can invite with `{ ...system, tenantId }`, with `system` from `@openprim/util/actor`. Those rest on nobody and are not counted
  by `rateLimit`. Anybody else who is no active member of the team can't invite, and neither can an API key.
- Nobody can find out who has an account. With `people`, as above but with an `email` for each, `invite` throws `AlreadyMemberError` for a member of this
  team, whom everybody who may invite can see anyway.
- `send` has failed when it throws, takes longer than a minute, or gives back an `error` or a `Response` that is not ok. The invitation stays, with
  `sentAt: null`. Call `invitations.sendWaiting()` from a timer, and it tries again.
- `alsoSave: (change, db) => [auditStatement(db, …)]` saves an entry in your log together with every change, or neither. `auditStatement` is from `@openprim/audit`.
- It needs the tables of `dbTenants`. With Drizzle Kit, export `invitations` beside `tenants` and `members`. For D1, `invitationsD1Sql()` gives the statements.

## Members who wait or are kept out

A member with the status `pending_approval` is invited and can't do anything yet. Neither can a frozen one:

```ts
await teams.addMember({ tenantId: acme.id, userId: 'cat', roleKey: 'viewer', status: 'pending_approval' })
await teams.approveMember(acme.id, 'cat') // the invited member is in
await teams.freezeMember(acme.id, 'cat') // out for a while
await teams.unfreezeMember(acme.id, 'cat') // and back in
```

`approveMember` never brings back somebody who is frozen: it throws `MembershipFrozenError`. So approving an old invitation again
does no harm. `unfreezeMember` gives back the status from before: whoever was only invited still has to be approved.

With Drizzle Kit, export `tenants` and `members` from your schema file instead of calling `pushSchema`. For the migration files of D1, `tenantsD1Sql()` gives
the statements. Query the tables for lists of your
own.

If you have team tables already, implement `TenancyStore` over them:

- Let `createTenant` save the owner as an active member in the same transaction, and refuse an empty `ownerId`.
- `activateMember` is optional. Without it, `approveMember` and `unfreezeMember` throw. Check the status `from` in the statement that
  changes it, so that nobody who was frozen in between gets in.
- Let `freezeMember` save the status from before, and `activateMember` give it back when `from` is `frozen`. Otherwise somebody who was only
  invited gets in without an approval.
- `listTeamsOf` and `handOver` are optional, too. Without them, `teamsOf` and `handOver` of `createMembers` throw. Let `handOver` change both members and
  `ownerId` in one transaction, and look there whether the one who hands over is still an owner.
- `removeMember`, `setMemberRole`, `freezeMember` and `activateMember` get what the member was as `was`. For `activateMember`, only its role counts. Make it a part of the statement, and throw `MemberChangedError` when
  it does not fit any more, so that nobody changes a member who got a higher role a moment ago.
- `beforeJoin` and `alsoSave` of `createMembers` need `withStep`, which `dbTenants` has.
- Put a unique index on the slug. Without one, a second team with the same slug can be the answer of `getTenantBySlug`.

For tests, `createMemoryTenancyStore` keeps everything in memory. It takes `ownerRole` and keeps the last owner, too, but doesn't
throw `SlugTakenError` or `AlreadyMemberError`: adding somebody twice replaces them.

| Import | What it has |
| --- | --- |
| `@openprim/tenancy/store-db` | `dbTenants`, teams and members in your Postgres or D1. Needs `npm install drizzle-orm @openprim/db` |
| `@openprim/tenancy/members` | `createMembers`, the page of a team, with the rules about who may change whom |
| `@openprim/tenancy/invitations` | `createInvitations`, invitations by email in your Postgres or D1. Needs `npm install drizzle-orm @openprim/db` |
| `@openprim/tenancy/rbac-triad` | `roles: dbRoles(db)` keeps roles and permissions in your Postgres. `pushSchema(db)` creates the tables. Needs `npm install drizzle-orm` |
| `@openprim/tenancy/isolation-rls` | `runInTenant` and `tenantPolicyDDL`, for PostgreSQL row-level security. Needs `npm install drizzle-orm @openprim/db` |
| `@openprim/tenancy/isolation-fk` | For Postgres: `createFkIsolation`, a query wrapper that adds the tenant filter to the main table of a statement. Needs `npm install drizzle-orm` |

## Keep tenants apart

Use `createFkIsolation` for queries built with Drizzle's query builder. Use `runInTenant`, with a row-level security policy on each tenant table, for SQL you write yourself.

- `createFkIsolation` adds the tenant filter to the main table of each statement. Joins, set operations like `union`, and `update … from` throw `ScopeViolationError`.
- `runInTenant` sets the tenant for one transaction, and Postgres applies your policies. Create a restricted database role and run the statements from `tenantPolicyDDL` first. If the role is a superuser or can bypass the policies, `runInTenant` throws.

[Multi-tenant Postgres with Drizzle: keep each customer's rows apart](https://openprim.net/guides/multi-tenant-postgres-row-level-security-drizzle) has the role, the policies and the queries for `runInTenant`.
