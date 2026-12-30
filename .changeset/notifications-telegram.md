---
"@openprim/notifications": minor
---

`telegramChannel` from `@openprim/notifications/telegram` sends notifications from your Telegram bot, as plain text, to a person, a group, a topic or a channel. It needs no other package and runs on Node and on Cloudflare Workers.

A failed delivery can now say how long the provider asks you to wait: `error.retryAfterMs`.
