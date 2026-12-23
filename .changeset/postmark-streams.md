---
"@openprim/mail": minor
---

Send newsletters on a broadcast stream of Postmark: `makePostmarkAdapter({ serverToken, messageStream: 'broadcast' })`. `makePostmarkBatch` takes `messageStream` too. Without it, emails go out on the stream for transactional email, as before.
