---
"@openprim/util": minor
---

`handleCalls` of `@openprim/util/calls` can take calls from programs, which send an API key and no `Origin`:

```ts
handleCalls(request, { origin, actor, key: (key) => keyActor(keys, key) }, calls)
```

A request with `Authorization: Bearer <key>` then belongs to that key alone, and its cookies count for nothing. A key that doesn't work gets the new error `INVALID_KEY` (401), and a program that sent none gets `KEY_MISSING` (401). Every other request is checked as before, and without `key` nothing changes.
