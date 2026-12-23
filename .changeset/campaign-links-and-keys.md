---
"@openprim/marketing": minor
---

`oneClickUnsubscribeUrl` can be an async function. That way you can sign each link with `hmacSign` from `@openprim/util/crypto`, and only your app can make one. The README shows how to check it.

Through `@openprim/marketing/self-managed`, a campaign with other texts reaches everybody, also when Resend has had one with the same name in the last 24 hours. That goes for a campaign whose text you correct, too: pass `only: error.result.remaining` to send it to the people who don't have it yet.

Let a campaign finish before you update. Resend and Brevo don't recognize its emails afterwards, so sending the whole campaign again would reach everybody again.
