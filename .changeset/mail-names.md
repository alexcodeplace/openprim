---
"@openprim/mail": patch
---

A name such as `Lovelace, Ada <ada@example.com>` goes to Postmark and Amazon SES in quotes, so a list of recipients stays as you wrote it. Names with letters outside ASCII, such as `עדה <ada@example.com>`, go to Amazon SES encoded, as its documentation asks for.
