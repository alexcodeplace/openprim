---
"@openprim/ai": patch
---

`google('')` throws at once, as `anthropic` and `openaiCompat` do. With a `createClient` of your own, the key can be empty.
