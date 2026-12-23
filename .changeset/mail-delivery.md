---
"@openprim/mail": minor
---

Every field of a message now reaches the provider, or `mail.send()` refuses the message:

- Amazon SES gets your `headers`, such as `List-Unsubscribe`. It takes 15 at most, in plain ASCII, and none that it sets itself.
- Postmark gets your `tags` as metadata, up to 10 of them, and Brevo as tags. SendGrid refuses more than 10, where the rest used to be left out.
- Brevo gets the names of recipients apart from their addresses.
- Brevo gets the `idempotencyKey` where it reads it, as a UUID made from yours. Before, a second try could send the email again.

`error.message` has no addresses and none of the provider's words anymore. The words are in `error.cause`, and an invalid address is named by its place, as in `invalid address in to[1]`. If your code reads `error.message` to tell errors apart, use `error.cause`.
