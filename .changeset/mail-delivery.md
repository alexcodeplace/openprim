---
"@openprim/mail": minor
"@openprim/marketing": minor
"@openprim/notifications": minor
"@openprim/auth": patch
---

Update these four together if your app has more than one of them.

Your `headers` and `tags` reach every provider now, or `mail.send()` refuses the message before it sends anything:

- Amazon SES gets your `headers`, such as `List-Unsubscribe`. It takes 15 at most, in plain ASCII, and none that it sets itself.
- Postmark gets your `tags` as metadata: up to 10, with 20 characters in a name and 80 in a value. Brevo gets them as tags. SendGrid refuses more than 10, where the rest used to be left out.
- Brevo gets the names of recipients apart from their addresses, up to 70 characters each.
- A header or tag that is `undefined` is left out, and `null` is refused.

An email that went out without its headers or tags before can be refused now. Check the limits above if you send through Amazon SES, Postmark, Brevo or SendGrid.

Brevo gets the `idempotencyKey` where it reads it, as a UUID made from yours. Before, a second try sent the email again. Now Brevo sends nothing for a key it has had in the last 30 minutes, and `mail.send()` returns `duplicate: true`: Brevo has seen the key, which doesn't say if the first email went out. After 30 minutes a second try can send the email twice. Amazon SES, Postmark and SendGrid have no such key, and it is still left out there.

`error.message` has no addresses and none of the provider's words anymore, in `@openprim/marketing/brevo` too. The words are in `error.cause`, so log the message and not the whole error. `error.status` has the status of the provider's answer, which is `error.cause.status` in `@openprim/marketing/brevo`. An invalid address is named by its place, as in `invalid address in to[1]`. If your code reads `error.message` to tell errors apart, use the status or `error.cause`. Too many requests are `retryable` at every provider.

A campaign goes on after an address that is refused, and lists it in `refused` with the code `not-accepted`. Before, everybody after it got nothing. People whose email Brevo or Resend has had already are in the new list `unconfirmed`. Somebody who is on two lists gets one email. Unsubscribe links with letters such as Hebrew ones are encoded, and one that is too long or doesn't start with `https://` stops the campaign before the first email.

The email channel of `@openprim/notifications` recognizes a refused message when your app has two copies of `@openprim/mail`, and doesn't try it again. An email that Brevo has had already has the status `deduped`.
