---
"@openprim/mail": patch
"@openprim/notifications": patch
---

The checks on subjects, headers and names cover more input. These are refused with a `MailValidationError` before anything is sent:

- A name with an `@` and a comma, a semicolon, a backslash, or a quote or parenthesis that is never closed, such as `Support @ Acme, Inc. <support@example.com>`. Without the `@`, `Acme, Inc. <support@example.com>` works as before.
- A subject that ends in a line break. Use `subject.trim()`.
- A custom header folded over more than one line. Write it on one.
- An SVG inside the HTML under any of its type names, and files in an adapter that got another provider's attachments.

An adapter with `attachments: null` sends plain emails. The email channel of `@openprim/notifications` marks a refused message as not retryable, because it's refused every time.
