---
"@openprim/mail": minor
---

Send files through Resend, Amazon SES, Postmark, Brevo and SendGrid, and pictures inside the HTML through all of them except Brevo. Import your provider's part from `@openprim/mail/attachments`, such as `resendAttachments`, and pass it to the adapter as `attachments`. File names, content types and the size of the email are checked before anything is sent.
