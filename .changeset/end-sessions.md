---
"@openprim/auth": minor
---

`engine.endSessions(userId)` ends all sessions and tokens of a user, on all devices, with the custom engine and with Better Auth. A password reset, a new password and `disableUser` use it.

Signed tokens of Better Auth are the exception, because a service can check them without asking you. They work until they run out: a JWT for 15 minutes, an access token for a `resource` for 1 hour, and an ID token for 10 hours. The README says how to change these times.

- **With `createCustomEngine`, `setPassword` now ends the service tokens of the user, too.** Scripts that use one need a new token afterwards. If somebody only changes the password as a routine, pass `setPassword(userId, password, { keepTokens: true })`. Leave it out for a reset.
- `setPassword` needs the table `service_tokens` for that, as `disableUser` did before. If you never made it, call `pushSchema(db)` from `@openprim/auth/engine-custom`.
- Both engines take `endTokens`, a function that ends what they do not know. If you use `/oauth-provider` or `/api-keys`, call `revokeTokensForSubject` and `revokeApiKeysForOwner` in it.
- `revokeTokensForSubject(db, subjectId)` from `/oauth-provider` is new. It ends every token of a subject and every code that is not redeemed yet.
- `setPassword` and `disableUser` of the custom engine change everything in one step or nothing, and `setPassword` works on D1. For an ID that nobody has, `setPassword` throws `UserNotFoundError`.
