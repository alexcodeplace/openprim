---
"@openprim/auth": minor
"@openprim/db": minor
"@openprim/util": minor
---

Nobody is signed out by this version, except in two cases. Look at these first:

- **You set `accessCookieName` in `createCustomEngine`, but keep the token in a cookie called `access_token`.** `getSession` now reads the cookie that the option names. Pass `accessCookieName: 'access_token'`, or visitors count as signed out.
- **You wrote an engine of your own that throws for an expired token.** Return null from `verifySession` for a wrong or expired token, or throw `InvalidSessionError`. For any other error, `getSession` throws `SessionCheckError`, and these visitors see an error instead of the sign-in page.

`@openprim/auth`:

- `getSession` throws `SessionCheckError` when the session could not be checked, for example because the database did not answer. Answer it with a 503, and recognize it with `isSessionCheckError`. Null means that nobody is signed in.
- `refreshCookieName` is gone. Delete it from your configuration.
- A JWT from Better Auth, out of `/token` or the `set-auth-jwt` header, works for 15 minutes. Sessions last as long as before. **If one of your services accepts the JWT alone**, it refuses a visitor 15 minutes after the JWT was made, until your client gets the next one from `/token`. That takes no new sign-in. After a 401 from `/token`, ask `/get-session` before you send anybody to the sign-in page, because `/token` answers 401 in an outage, too. For a longer time, set `jwtExpiresInSeconds` in `createBetterAuthEngine`, for example `60 * 60 * 24` for a day.
- A JWT that you gave out already keeps its time. To end them all, delete the rows of the table `jwks` and let your services load `/jwks` again. Nobody has to sign in again.
- `createBetterAuthEngine` takes `rateLimit`, like `createCustomEngine`. It is asked for each sign-in with a password, from `signIn` and through `handler`.
- `/oauth-provider`: a code that is redeemed a second time ends the token it gave. A client that sends the same code twice has to start the sign-in again.
- `withOperatorSession` returns what your function returned, also when its session could not be deleted afterwards. Inside a transaction of yours it still throws the `cleanup` error, so that the transaction rolls back.

`@openprim/db`: `withAdvisoryLock` needs a client in an open transaction, because the lock lasts as long as the transaction. Otherwise it throws `TransactionCapabilityError`. Call it inside `db.transaction` and pass `tx`.

`@openprim/util`: `issueSessionCsrfToken` and `verifySessionCsrfToken` from `/csrf` make and check a token that belongs to one session. `verifyDoubleSubmit` works as before, and the README says how to use it.
