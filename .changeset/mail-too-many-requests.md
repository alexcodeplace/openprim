---
"@openprim/mail": minor
---

Too many requests are worth another try at every provider: the error is `retryable` at Amazon SES, Postmark and Brevo now, as it was at Resend and SendGrid. `error.retryAfterMs` says how long to wait when Resend, Brevo or SendGrid names a time.

When Brevo says that it has had an `idempotencyKey` already, `mail.send()` returns `{ id, provider, duplicate: true }` and doesn't throw, because the first email went out.
