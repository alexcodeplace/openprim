---
"@openprim/auth": minor
---

API keys have the same four words as the keys for scripts of `createCustomAuth`: `issue`, `verify`, `list` and `revoke`. `list` is new and says whose key it is, what it may do and when it was last used. **The keys that you gave out go on working,** and the table stays as it is.

| Before, from `@openprim/auth/api-keys` | After |
| --- | --- |
| | `const keys = dbApiKeys(db)` |
| `issueApiKey(db, { owner, issuedBy: { owner }, scopes, expiresAt })` | `keys.issue({ owner, capabilities, expiresAt })` |
| `verifyApiKey(db, key)` with `{ id, owner, scopes }` | `keys.verify(key)` with `{ id, owner, capabilities }` |
| `ApiKeyRevokedError`, `ApiKeyExpiredError` from `verifyApiKey` | `null`, as for a key that is wrong |
| `verifyApiKey(db, key, { isOwnerActive })` | `dbApiKeys(db, { isOwnerActive }).verify(key)` |
| `verifyApiKey(db, key, { now, onLastUsedAtUpdateError })` | removed. A key works also when its last use can't be noted |
| `revokeApiKey(db, { id, owner })` | `keys.revoke({ id, owner })` |
| `revokeApiKeysForOwner(db, owner)` | `keys.revokeAll(owner)` |
| `ApiKeyOwnerMismatchError` | removed, with `issuedBy`. Check yourself that the signed-in user may make a key for this owner |
| `InvalidApiKeyOwnerError`, `InvalidApiKeyScopesError` | `TypeError` |
| `ApiKeyLastUsedAtUpdateError`, `ApiKeyError`, `isApiKeyError`, `isApiKeyExpiredError`, `isApiKeyRevokedError`, `isApiKeyOwnerMismatchError`, `isApiKeyLastUsedAtUpdateError`, `isInvalidApiKeyOwnerError`, `isInvalidApiKeyScopesError`, `IssueApiKeyInput`, `IssuedApiKey`, `VerifiedApiKey`, `VerifyApiKeyOptions` | removed |
