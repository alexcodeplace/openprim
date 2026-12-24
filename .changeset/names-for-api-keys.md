---
"@openprim/auth": minor
---

- An API key can have a name: `keys.issue({ owner, name: 'Backup', capabilities })`, and `keys.list` gives it back. It needs no migration. Versions before this one refuse a key with a name, so update every server before you give the first one, and don't go back after it. Keys without a name work with every version.
- `requestActor(request, answer, { auth, keys, user })` says who sent a request: somebody with a session, or a program with an API key. `keyActor(keys, key)` does it for a key alone.
- `normalizeEmail(email)` is the check that this package does itself: the address in small letters, or null when it is not exactly one. `createUser` stays as it is.
