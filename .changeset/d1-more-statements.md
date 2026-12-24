---
"@openprim/content": patch
"@openprim/fields": patch
---

On D1, a change of an entry, a content type, a field group, a block or an options page takes up to 900 statements in one batch, with those of your `onChange` and of your own checks. It was 50, although D1 counts a batch as one query.
