# @openprim/tenancy

Teams, members, roles and permissions for multi-tenant apps.

More on the package page: [openprim.net/packages/tenancy](https://openprim.net/packages/tenancy)

```sh
npm install @openprim/tenancy
```

```ts
import { createMemoryTenancyStore, createTenancy } from '@openprim/tenancy'
import { createFlatRbac } from '@openprim/tenancy/rbac-flat'

const tenancy = createTenancy({ store: createMemoryTenancyStore(), rbac: createFlatRbac() })

const acme = await tenancy.createTenant({ slug: 'acme', name: 'Acme', ownerId: 'user-1' })
await tenancy.addMember({ tenantId: acme.id, userId: 'user-2', roleKey: 'moderator', status: 'active' })

await tenancy.resolveCapabilities('user-2', acme.id) // ['moderate_posts', 'ban_users', 'read', 'create_post']
await tenancy.resolveCapabilities('stranger', acme.id) // []
```

`createMemoryTenancyStore` keeps everything in memory, which is handy for tests. In your app, implement `TenancyStore` over your own tables.

| Import | What it has |
| --- | --- |
| `@openprim/tenancy/rbac-flat` | Roles from a map you pass in |
| `@openprim/tenancy/rbac-triad` | Roles and permissions in your database. Needs `npm install drizzle-orm` |
| `@openprim/tenancy/isolation-rls` | `runInTenant` and `tenantPolicyDDL`, for PostgreSQL row-level security. Needs `npm install drizzle-orm` |
| `@openprim/tenancy/isolation-fk` | `createFkIsolation`, a query wrapper that adds the tenant filter to the main table of a statement. Needs `npm install drizzle-orm` |

`@openprim/tenancy` and `/rbac-flat` run without Drizzle, but their types name Drizzle's. With `skipLibCheck: false` in your TypeScript config, run `npm install drizzle-orm` for them too.

## Keep tenants apart

Use `createFkIsolation` for queries built with Drizzle's query builder. Use `runInTenant`, with a row-level security policy on each tenant table, for SQL you write yourself.

- `createFkIsolation` adds the tenant filter to the main table of each statement. Joins, set operations like `union`, and `update … from` throw `ScopeViolationError`.
- `runInTenant` sets the tenant for one transaction, and Postgres applies your policies. Create a restricted database role and run the statements from `tenantPolicyDDL` first. If the role is a superuser or can bypass the policies, `runInTenant` throws.
