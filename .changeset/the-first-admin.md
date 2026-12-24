---
"@openprim/auth": minor
---

The part that gives an empty site its first admin is called `/first-admin`. It was called `/email-ownership`. The table keeps its name and rows, and a link that was sent before the update still works.

| Before | After |
| --- | --- |
| `@openprim/auth/email-ownership` | `@openprim/auth/first-admin` |
| `createEmailOwnership({ ownerRole, verificationPage, … })` | `createFirstAdmin({ roles, role, page, … })`, where `roles` is the list that you give to `createCustomAuth` |
| `rateLimit: async (email) => true` | `rateLimit: { limit: async ({ key }) => ({ success: true }) }`, for example a rate limiter of Cloudflare as it is |
| `pepper: { currentVersion: 'v1', secrets: { v1: secret } }` | goes on, and `pepper: secret` means the same |
| `owner.subjectId` from `verify` | `claim.userId` |
| `emailOwnershipCreationSql()` | `firstAdminCreationSql()`, or `await pushSchema(db)` |
| `EmailOwnershipError`, `isEmailOwnershipError` | `FirstAdminError`, `isFirstAdminError` |
| The codes `EMAIL_OWNERSHIP_INVALID`, `EMAIL_OWNERSHIP_NOT_CURRENT`, `EMAIL_OWNERSHIP_RATE_LIMITED`, `EMAIL_OWNERSHIP_UNAVAILABLE` in `errorResponse` | `FIRST_ADMIN_INVALID`, `FIRST_ADMIN_NOT_CURRENT`, `FIRST_ADMIN_RATE_LIMITED`, `FIRST_ADMIN_UNAVAILABLE` |
| `EmailOwnership`, `EmailOwnershipConfig`, `EmailOwnershipMode`, `EmailOwnershipErrorCode`, `VerifiedEmailOwner` | `FirstAdmin`, `FirstAdminConfig`, `FirstAdminMode`, `FirstAdminErrorCode`, `FirstAdminClaim` |

A `role` that is not in `roles` is an error at once, before a link goes out.

`issue`, `verify`, `currentAuthority`, `provisionPostgres` and `prepareD1` stay as they are. The transaction for
`provisionPostgres` can be at `READ COMMITTED`, which is the default, or at `SERIALIZABLE`. With `REPEATABLE READ` it throws `FirstAdminError`.
