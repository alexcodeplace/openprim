---
"@openprim/auth": minor
---

`@openprim/auth` no longer installs `@openprim/mail`. Only `/first-admin` and `/otp-email` send emails, and they send them with the `mail` that you pass. If your app imports `@openprim/mail`, install it yourself: `npm install @openprim/mail`.

`createMail` and the adapters of `@openprim/mail` fit as before, and an object of your own with `send({ from, to, subject, text })` fits, too. Its type is `MailSender`.

A wrong address, an empty subject or text, and a line break in the subject are still refused before anything is sent, also when you pass an adapter as it is. `/otp-email` now refuses them before it stores the code, too, so an earlier code still works. For an address that no email can go to, such as `ann@example..com`, `issueAndSend` throws the error with the code `OTP_EMAIL_INVALID` and the status 422, where your visitor got a general error before.

For a wrong `from`, subject or text, the error of `/otp-email` still has the name `MailValidationError` and a `field`, but it is no longer an `instanceof` the class in `@openprim/mail`, so check its `name`.
