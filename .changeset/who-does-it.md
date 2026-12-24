---
"@openprim/util": minor
"@openprim/notifications": patch
---

`@openprim/util/actor` says who does something, in one shape for every package: `{ userId, capabilities, tenantId? }`. `can(actor, 'orders.manage')` asks, `assertCan` throws `PermissionDeniedError` (403), and `system` is for your own webhooks and timers.

`errorResponse` takes its options by name, and also the headers that you gave to `auth.require`, so that a renewed sign-in reaches the browser with an error too. An error is
never kept in a shared cache, also when those headers say that the page may be.

| Before | After |
| --- | --- |
| `errorResponse(error, texts, report)` | `errorResponse(error, texts, { report })` |
| | `errorResponse(error, texts, { answer })` |
