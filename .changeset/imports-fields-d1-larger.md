---
"@openprim/fields": patch
---

Imports of fields:

- D1 takes much larger files. The values of all these records together could have 1 MB, and the whole file 2 MB. Now each record can have up to 1.95 MB with what it replaces, and a file about 8,000 records and versions. An import that you started before goes on.
- An import on D1 can be undone, too, when the names of two fields begin alike, such as `rows` and `rows_two`.
- Publishing on PostgreSQL writes many values of a group with each statement, so the site waits for a shorter time.
