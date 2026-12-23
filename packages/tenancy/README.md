# @openprim/tenancy

Teams, members, roles and permissions for multi-tenant apps.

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

await teams.resolveCapabilities('ann', acme.id) // all of them: ['projects:read', 'projects:write']
```

`db` is your Postgres database from `@openprim/db`. Whoever creates a team is its first member, with the role `owner`. Call it
something else with `dbTenants(db, { ownerRole: 'admin' })`. A slug that is taken throws `SlugTakenError`, and adding somebody twice
throws `AlreadyMemberError`. The last active owner can't be removed, frozen or given another role: that throws `LastOwnerError`.

These calls don't ask who makes them, so check that first. Nobody should give a role that can do more than they can themselves, or
change somebody who can do more:

```ts
const roles: Record<string, string[]> = { owner: ['members:manage', 'projects:read', 'projects:write'], viewer: ['projects:read'] }

async function setRole(signedInUserId: string, teamId: string, userId: string, roleKey: string) {
  const may = await teams.resolveCapabilities(signedInUserId, teamId)
  const member = (await teams.listMembers(teamId)).find((each) => each.userId === userId)
  const needed = ['members:manage', ...(roles[member?.roleKey ?? ''] ?? []), ...(roles[roleKey] ?? [])]
  if (!member || !roles[roleKey] || !needed.every((each) => may.includes(each))) throw new Error('Not allowed')
  await teams.setMemberRole(teamId, userId, roleKey)
}
```

Do the same before `addMember`, `removeMember`, `freezeMember` and `suspendTenant`.

An invited member with the status `pending_approval` can't do anything yet, and neither can a frozen one. `TenancyStore` has no call to
let them in, so change your table:

```ts
import { members } from '@openprim/tenancy/store-db'

await db.update(members).set({ status: 'active' })
  .where(and(eq(members.tenantId, acme.id), eq(members.userId, 'bob'), eq(members.status, 'pending_approval'))) // a frozen member stays frozen
```

With Drizzle Kit, export `tenants` and `members` from your schema file instead of calling `pushSchema`. Query them for lists of your
own, such as the teams of a user.

If you have team tables already, implement `TenancyStore` over them:

- Let `createTenant` save the owner as an active member in the same transaction, and refuse an empty `ownerId`.
- Put a unique index on the slug. Without one, a second team with the same slug can be the answer of `getTenantBySlug`.

For tests, `createMemoryTenancyStore` keeps everything in memory. It takes `ownerRole`, too, but has none of the
three errors above.

| Import | What it has |
| --- | --- |
| `@openprim/tenancy/store-db` | `dbTenants`, teams and members in your Postgres. Needs `npm install drizzle-orm @openprim/db` |
| `@openprim/tenancy/rbac-flat` | Roles from a map you pass in |
| `@openprim/tenancy/rbac-triad` | Roles and permissions in your database. `pushSchema(db)` creates the tables. Needs `npm install drizzle-orm` |
| `@openprim/tenancy/isolation-rls` | `runInTenant` and `tenantPolicyDDL`, for PostgreSQL row-level security. Needs `npm install drizzle-orm @openprim/db` |
| `@openprim/tenancy/isolation-fk` | `createFkIsolation`, a query wrapper that adds the tenant filter to the main table of a statement. Needs `npm install drizzle-orm` |

## Keep tenants apart

Use `createFkIsolation` for queries built with Drizzle's query builder. Use `runInTenant`, with a row-level security policy on each tenant table, for SQL you write yourself.

- `createFkIsolation` adds the tenant filter to the main table of each statement. Joins, set operations like `union`, and `update … from` throw `ScopeViolationError`.
- `runInTenant` sets the tenant for one transaction, and Postgres applies your policies. Create a restricted database role and run the statements from `tenantPolicyDDL` first. If the role is a superuser or can bypass the policies, `runInTenant` throws.
