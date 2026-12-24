---
"@openprim/notifications": patch
---

`webPushChannel` checks the address of a subscription with `publicUrl` of `@openprim/util/public-address`. It also refuses the endings `private`, `test`, `invalid` and `onion` now, which no push service has.

It waits 10 seconds for an endpoint, so one that stays silent no longer holds up the channels after it. It also closes the connection as soon as it knows the status.
