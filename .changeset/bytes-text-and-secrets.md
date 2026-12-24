---
"@openprim/util": minor
---

Bytes as text, and secrets that know their key and their owner, in `@openprim/util/crypto`.

```ts
const box = createSecretBox({ current: 'v1', keys: { v1: env.SECRET_KEY } }) // the key that you have now
const stored = await box.seal(apiKey, { for: `connection:${id}` })
await box.open(stored, { for: `connection:${id}` })
```

**What you stored with `encryptSecret` stays readable.** Give the same key to `createSecretBox`, under a name of your choice, and `open` reads the old texts too. They get their owner and the name of the key when you seal them again. A new text is a little longer: the name of the key, a dot, and the same as before. So look at the length of your column.

| Before | After |
| --- | --- |
| `encryptSecret(secret, key)` | `createSecretBox({ current: 'v1', keys: { v1: key } }).seal(secret, { for: 'connection:42' })` |
| `decryptSecret(stored, key)` | `createSecretBox({ current: 'v1', keys: { v1: key } }).open(stored, { for: 'connection:42' })` |
| `decryptSecret` threw different errors | `open` throws `SecretBoxError`, with `SECRET_KEY_MISSING` or `SECRET_UNREADABLE` as its `code` |
| `base64url(bytes)` | `toBase64Url(bytes)` |
| Your own code for hex and base64 | `toHex`, `fromHex`, `toBase64`, `toBase64Url`, `fromBase64` |
| `sha256(text)` | the same, and also `sha256(bytes)` |
