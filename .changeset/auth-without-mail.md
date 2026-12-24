---
"@openprim/auth": minor
---

`@openprim/auth` no longer installs `@openprim/mail`. Only `/first-admin` and `/otp-email` send emails, and they send them with the `mail` that you pass. If your app imports `@openprim/mail`, install it yourself: `npm install @openprim/mail`.

`createMail` and the adapters of `@openprim/mail` fit as before, and an object of your own with `send({ from, to, subject, text })` fits, too. Its type is `MailSender`.

A wrong address, an empty subject or text, and a line break in the subject are still refused before anything is sent, also when you pass an adapter as it is. The error of `/otp-email` still has the name `MailValidationError` and a `field`, but it is no longer an `instanceof` the class in `@openprim/mail`, so check its `name`.
