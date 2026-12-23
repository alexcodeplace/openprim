---
"@openprim/mail": minor
---

Your `headers` and `tags` reach every provider now, or `mail.send()` refuses the message before it sends anything:

- Amazon SES gets your `headers`, such as `List-Unsubscribe`. It takes 15 at most, in plain ASCII, and none that it sets itself.
- Postmark gets your `tags` as metadata: up to 10, with 20 characters in a name and 80 in a value. Brevo gets them as tags. SendGrid refuses more than 10, where the rest used to be left out.
- Brevo gets the names of recipients apart from their addresses.
- Brevo gets the `idempotencyKey` where it reads it, as a UUID made from yours. Before, a second try could send the email again. Amazon SES, Postmark and SendGrid have no such key, and it is still left out there.

An email that went out without its headers or tags before can be refused now. Check the limits above if you send through Amazon SES, Postmark or SendGrid.

`error.message` has no addresses and none of the provider's words anymore. The words are in `error.cause`, and an invalid address is named by its place, as in `invalid address in to[1]`. If your code reads `error.message` to tell errors apart, use `error.cause`.
