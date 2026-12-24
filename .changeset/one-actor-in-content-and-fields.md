---
"@openprim/content": minor
"@openprim/fields": minor
---

Who does something is `{ userId, capabilities, tenantId? }` everywhere, the same as what `auth.require` gives you, and it is always the second argument of a call. For your own timers and scripts there is `system` from `@openprim/util/actor`, which may do everything.

| Before | After |
|---|---|
| type `ContentPrincipal`: `{ id, capabilities: new Set(['post.publish']), member, system, tenantId }` | `{ userId, capabilities: ['post.publish', 'content.members'], tenantId }`, or `system` |
| `authorizeContentAction({ principal, … })`, `buildContentQueryPredicate(query, { principal, types, statuses })`, `context.principal` in hooks | the same with `actor` |
| `planContentImport(db, authorization, principal, bundle, …)`, and every other import call with `authorization` before the person | `planContentImport(db, actor, authorization, bundle, …)` |
| `startContentImport(tx, journal, authorization, principal, …)`, `publishContentImport(tx, journal, authorization, effects, principal, …)`, `resumeContentImport`, `rollbackContentImport`, `planPublishedContentImportReverse`, `reversePublishedContentImport` | `startContentImport(tx, actor, journal, authorization, …)`, `publishContentImport(tx, actor, journal, authorization, onChange, …)` and so on |
| `ContentAuthorizationError.principalId` | `userId` |
| type `FieldsPrincipal`, and `principal: { id, capabilities: new Set([…]) }` in the `FieldsContext` | `actor: { userId, capabilities: […] }` |
| `FieldAuthorizationError`, `isFieldAuthorizationError` (`FIELD_FORBIDDEN`) from `@openprim/fields` | `PermissionDeniedError`, `isPermissionDeniedError` from `@openprim/util/actor` (`PERMISSION_DENIED`) |

Categories, and the export and import of one file with everything, throw `PermissionDeniedError` too when a right is missing. Receipts and hashes that are saved already stay valid.
