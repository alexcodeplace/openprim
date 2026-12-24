# @openprim/tenancy

Teams, their members and what each role may do, in your own Postgres or Cloudflare D1. `teams.can(teamId, userId, 'projects:write')` answers in front of a route, and for Postgres there's row-level security to keep the rows of each customer apart.

More on the package page: [openprim.net/packages/tenancy](https://openprim.net/packages/tenancy)

```sh
npm install @openprim/tenancy
```

```ts
import { createTenancy } from '@openprim/tenancy'
import { dbTenants, pushSchema } from '@openprim/tenancy/store-db'

await pushSchema(db) // creates the two tables, once
const teams = createTenancy({
  store: dbTenants(db),
  roles: { owner: ['projects:read', 'projects:write'], viewer: ['projects:read'] },
})

const acme = await teams.createTenant({ slug: 'acme', name: 'Acme', ownerId: 'ann' })
await teams.addMember({ tenantId: acme.id, userId: 'bob', roleKey: 'viewer', status: 'active' })

await teams.can(acme.id, 'ann', 'projects:write') // true
await teams.can(acme.id, 'bob', 'projects:write') // false
await teams.can(acme.id, 'eve', 'projects:read') // false

const actor = await teams.actor(acme.id, 'ann') // { userId: 'ann', tenantId: acme.id, capabilities: ['projects:read', 'projects:write'] }
```

Every other package takes `actor` as the one who does something. With [`@openprim/auth`](https://www.npmjs.com/package/@openprim/auth), the
sign-in says who it is and the team says what they may do:

```ts
const { userId } = await auth.require(request, 'user', answer)
const actor = await teams.actor(teamId, userId) // nothing for strangers, frozen members and teams that are not active
```

`roles` lists everything that each role may do. The `roles` of `@openprim/auth` are different: there each role says what it adds to the ones before it.

`db` is your Postgres database from `@openprim/db`, or a client for Cloudflare D1: `createD1Client(env.DB, { schema: tenantSchema })`. Whoever creates a team is its first member, with the role `owner`. Call it
something else with `dbTenants(db, { ownerRole: 'admin' })`. A slug that is taken throws `SlugTakenError`, and adding somebody twice
throws `AlreadyMemberError`. The last active owner can't be removed, frozen or given another role: that throws `LastOwnerError`.

These calls don't ask who makes them, so check that first. Nobody should give a role that can do more than they can themselves, or
change somebody who can do more. Nobody changes themselves:

```ts
const roles: Record<string, string[]> = { owner: ['members:manage', 'projects:read', 'projects:write'], viewer: ['projects:read'] }

async function checkMayChange(signedInUserId: string, teamId: string, userId: string, newRole?: string) {
  const { capabilities: may } = await teams.actor(teamId, signedInUserId)
  const member = (await teams.listMembers(teamId)).find((each) => each.userId === userId)
  const needed = ['members:manage', ...(roles[member?.roleKey ?? ''] ?? []), ...(roles[newRole ?? ''] ?? [])]
  const unknownRole = newRole !== undefined && !roles[newRole]
  if (!member || userId === signedInUserId || unknownRole || !needed.every((each) => may.includes(each))) throw new Error('Not allowed')
}

async function setRole(signedInUserId: string, teamId: string, userId: string, roleKey: string) {
  await checkMayChange(signedInUserId, teamId, userId, roleKey)
  await teams.setMemberRole(teamId, userId, roleKey)
}
```

Call `checkMayChange` before `removeMember`, `freezeMember`, `approveMember` and `unfreezeMember` too. For `addMember` there is no member yet, so check
`members:manage` and the new role. Give `suspendTenant` a permission of its own.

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
own, such as the teams of a user.

If you have team tables already, implement `TenancyStore` over them:

- Let `createTenant` save the owner as an active member in the same transaction, and refuse an empty `ownerId`.
- `activateMember` is optional. Without it, `approveMember` and `unfreezeMember` throw. Check the status `from` in the statement that
  changes it, so that nobody who was frozen in between gets in.
- Let `freezeMember` save the status from before, and `activateMember` give it back when `from` is `frozen`. Otherwise somebody who was only
  invited gets in without an approval.
- Put a unique index on the slug. Without one, a second team with the same slug can be the answer of `getTenantBySlug`.

For tests, `createMemoryTenancyStore` keeps everything in memory. It takes `ownerRole` and keeps the last owner, too, but doesn't
throw `SlugTakenError` or `AlreadyMemberError`: adding somebody twice replaces them.

| Import | What it has |
| --- | --- |
| `@openprim/tenancy/store-db` | `dbTenants`, teams and members in your Postgres or D1. Needs `npm install drizzle-orm @openprim/db` |
| `@openprim/tenancy/rbac-triad` | `roles: createTriadRbac(db)` keeps roles and permissions in your Postgres. `pushSchema(db)` creates the tables. Needs `npm install drizzle-orm` |
| `@openprim/tenancy/isolation-rls` | `runInTenant` and `tenantPolicyDDL`, for PostgreSQL row-level security. Needs `npm install drizzle-orm @openprim/db` |
| `@openprim/tenancy/isolation-fk` | For Postgres: `createFkIsolation`, a query wrapper that adds the tenant filter to the main table of a statement. Needs `npm install drizzle-orm` |

## Keep tenants apart

Use `createFkIsolation` for queries built with Drizzle's query builder. Use `runInTenant`, with a row-level security policy on each tenant table, for SQL you write yourself.

- `createFkIsolation` adds the tenant filter to the main table of each statement. Joins, set operations like `union`, and `update … from` throw `ScopeViolationError`.
- `runInTenant` sets the tenant for one transaction, and Postgres applies your policies. Create a restricted database role and run the statements from `tenantPolicyDDL` first. If the role is a superuser or can bypass the policies, `runInTenant` throws.
