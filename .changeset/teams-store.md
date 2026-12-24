---
"@openprim/tenancy": minor
---

Teams and their members can live in your Postgres now, without a store of your own:

```ts
import { createTenancy } from '@openprim/tenancy'
import { dbTenants } from '@openprim/tenancy/store-db'

const teams = createTenancy({ store: dbTenants(db), roles: { owner: ['projects:write'], viewer: ['projects:read'] } })
```

- The path has the tables too: call `pushSchema(db)`, or export `tenants` and `members` from your schema file for Drizzle Kit. They are called `tenancy_tenants` and `tenancy_members`.
- Whoever creates a team is its first member. A slug that is taken throws `SlugTakenError`, and adding somebody twice throws `AlreadyMemberError`. The last active owner can't be removed, frozen or given another role: that throws `LastOwnerError`.
- `createTenancy` takes your roles as a plain object in `roles`. `rbac` works as before.
- A role with a name that every object has, such as `constructor`, gives no permissions. `createFlatRbac` threw a `TypeError` for it.
