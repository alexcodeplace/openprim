---
"@openprim/auth": minor
"@openprim/db": minor
"@openprim/util": minor
---

Nobody is signed out by this version. `@openprim/auth`:

- `getSession` throws `SessionCheckError` when the session could not be checked, for example because the database did not answer. It returned null, as for a visitor who is not signed in. Answer the error with a 503, and recognize it with `isSessionCheckError`. If you wrote an engine of your own, return null from `verifySession` for a wrong token, because an error now reaches `getSession`.
- `getSession` reads the cookie that `accessCookieName` of `createCustomEngine` names. The option had no effect. If you set it but keep the token in a cookie called `access_token`, pass `accessCookieName: 'access_token'`.
- `refreshCookieName` is gone, because nothing read it. Delete it from your configuration.
- A JWT from Better Auth, out of `/token` or the `set-auth-jwt` header, works for 15 minutes instead of 30 days. Sessions last as long as before, and a JWT you gave out already keeps its 30 days. **If one of your services accepts the JWT alone**, it refuses a visitor 15 minutes after the JWT was made, until your client gets the next one from `/token`. That takes no new sign-in. For a longer time, set `jwtExpiresInSeconds` in `createBetterAuthEngine`, for example `60 * 60 * 24` for a day, or `60 * 60 * 24 * 30` for what it was. Such a service accepts a JWT until it expires, also after a sign-out or a new password.
- `createBetterAuthEngine` takes `rateLimit`, like `createCustomEngine`. Pass one if you call `signIn` yourself.
- `/oauth-provider`: a code that is redeemed a second time ends the token it gave. A client that sends the same code twice has to start the sign-in again.
- `withOperatorSession` returns what your function returned, also when its session could not be deleted afterwards. Inside a transaction of yours it still throws the `cleanup` error, so that the transaction rolls back.

`@openprim/db`: `withAdvisoryLock` throws `TransactionCapabilityError` when its client is not in a transaction, because the lock would end before your function starts. Call it inside `db.transaction` and pass `tx`.

`@openprim/util`: `issueSessionCsrfToken` and `verifySessionCsrfToken` from `/csrf` make and check a token that belongs to one session. `verifyDoubleSubmit` works as before. Use it together with `isSameOrigin`.
