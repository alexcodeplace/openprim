---
"@openprim/mail": minor
---

An adapter that was not given `attachments` now refuses a message with files, because the email would arrive without them. A picture inside the HTML must be an image other than SVG, and two pictures can't share a `contentId`. An email takes at most 100 files, their names count towards its size, and encoding large files is about four times faster.
