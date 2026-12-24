---
"@openprim/ai": patch
"@openprim/mail": patch
"@openprim/marketing": patch
"@openprim/affiliate": patch
---

Requests to Anthropic, OpenAI-compatible providers, Brevo, SendGrid and Twilio no longer follow a redirect, so your key and what you send go to the provider alone.

If the `baseUrl` you pass to `openaiCompat` or `anthropic` redirects, for example from `http` to `https`, set it to the final address. Until then each call throws a `FatalError` that says so.
