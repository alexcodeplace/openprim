---
"@openprim/affiliate": minor
"@openprim/audit": minor
"@openprim/auth": minor
"@openprim/entitlements": minor
"@openprim/helpdesk": minor
"@openprim/jobs": minor
"@openprim/ledger": minor
"@openprim/menus": minor
"@openprim/notifications": minor
"@openprim/record-store": minor
"@openprim/tenancy": minor
---

Every package that keeps tables in Postgres can create them now, as the shop packages do:

```ts
import { pushSchema } from '@openprim/audit'

await pushSchema(db) // creates what is missing, and can run again
```

| Import | Tables |
| --- | --- |
| `@openprim/affiliate` | links, referrals, entries, enrollments, payouts, transfers, fraud events |
| `@openprim/audit` | `audit_log` |
| `@openprim/auth/engine-custom` | `auth_users`, `user_sessions`, `service_tokens` |
| `@openprim/auth/api-keys` | `api_keys` |
| `@openprim/auth/oauth-provider` | `oauth_clients`, `oauth_codes`, `oauth_tokens` |
| `@openprim/auth/engine-better-auth` | `platform_accounts`, `session`, `account`, `verification`, `jwks` |
| `@openprim/auth/oidc-provider-better-auth` | the ones of the engine, and the seven for `oauth_…` |
| `@openprim/entitlements` | `entitlements`, `entitlement_tier_grants` |
| `@openprim/helpdesk` | `support_messages`, `support_state_transitions`, `support_attachments`, `sla_policies` |
| `@openprim/jobs/db-poll`, `@openprim/jobs/outbox` | `jobs`, `outbox` |
| `@openprim/ledger`, `@openprim/ledger/vesting` | `ledger_entries`, `wallet_balances`, `ledger_entry_vesting`, `wallet_vesting` |
| `@openprim/menus` | `menus`, `menu_items` |
| `@openprim/notifications/inbox` | `notifications` |
| `@openprim/record-store/querier` | `record_store` |
| `@openprim/tenancy/rbac-triad` | `tenancy_roles`, `tenancy_permissions`, `tenancy_role_permissions` |

Several servers can call it at the same moment. It stops with an error before it changes anything in an `auth_users` or `oauth_codes` table that isn't ours.

With Drizzle Kit you don't need it. The functions that return SQL text stay.
