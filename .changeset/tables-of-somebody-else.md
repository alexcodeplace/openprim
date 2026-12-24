---
"@openprim/auth": patch
"@openprim/jobs": patch
---

`pushSchema` of `/engine-better-auth`, `/oidc-provider-better-auth`, `@openprim/jobs` and `/outbox` throws when your app already has another table with the same name, such as `session`, `account`, `jobs` or `outbox`. Before, the first sign-in or job failed.
