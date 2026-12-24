---
"@openprim/tenancy": minor
---

Teams and their members can live in Cloudflare D1, too:

```ts
import { createD1Client } from '@openprim/db/sqlite/d1'
import { dbTenants, pushSchema, tenantSchema } from '@openprim/tenancy/store-db'

const db = createD1Client(env.DB, { schema: tenantSchema })
await pushSchema(db)
const teams = createTenancy({ store: dbTenants(db), roles })
```

Everything works as on Postgres, also when two owners leave at the same moment. For a migration file, `tenantsD1Sql()` gives the statements.
