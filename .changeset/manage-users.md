---
"@openprim/auth": minor
---

The custom engine manages users without code of your own:

- `getUser({ id })` or `getUser({ email })` finds one user, and `listUsers` takes `role` and `status`.
- `createUser` works without a password, for an invite, and `startSession(userId)` signs somebody in without one.
- `setUserRoles` and `disableUser` take `{ keepOne: 'admin' }`. The last active user with that role keeps it, also when two administrators remove each other at the same moment. The call then throws `LastOfRoleError`.
- `createUser` throws `EmailTakenError` for an address that is taken. **If you look for the database error 23505 there, look for `isEmailTakenError(error)` instead.** A transaction around the call can go on after it. `errorResponse` answers it with a 500, so that strangers don't learn who has an account. Catch it on your page for administrators.
- With a `passwordHasher` of your own, an engine for every request costs no extra hash per sign-in. Make the hasher object once, outside the request.
- `setPassword`, `setUserRoles`, `disableUser` and `enableUser` work on D1.
