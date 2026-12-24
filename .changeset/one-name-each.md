---
"@openprim/util": minor
"@openprim/auth": minor
---

Three helpers that existed under two names have one name each.

**Everybody can still sign in.** `verifyPassword` of `@openprim/auth/engine-custom` knows the hashes of both helpers, and `createCustomAuth` too. A hash from `@openprim/util/password` is replaced by one with your `pepper` when that person signs in. The hashes of tokens are the same as before.

| Before | After |
| --- | --- |
| `import { hashToken } from '@openprim/util/tokens'`, `hashToken(token)` | `import { sha256 } from '@openprim/util/crypto'`, `sha256(token)` |
| `import { issueCsrfToken } from '@openprim/util/csrf'`, `issueCsrfToken()` | `import { generateOpaqueToken } from '@openprim/util/tokens'`, `generateOpaqueToken()` |
| `import { hashPassword, verifyPassword } from '@openprim/util/password'` | `import { hashPassword, verifyPassword } from '@openprim/auth/engine-custom'` |
| `hashPassword(password)` | `hashPassword(password, pepper)`, where `pepper` is a secret of yours: `openssl rand -hex 32` |
| `verifyPassword(password, stored)` | `verifyPassword(password, stored, pepper)` |
| `import type { DeriveBitsFn } from '@openprim/util/password'` | `import type { DeriveBitsFn } from '@openprim/auth/engine-custom'` |

If your own `passwordHasher` calls the two of `@openprim/util/password`, leave it out and pass only `pepper`.
