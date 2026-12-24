---
"@openprim/fields": patch
---

- Publishing an import on PostgreSQL writes the values of a group in parts of 500 rows, so the number of values in one statement has a limit.
- Publishing an import on D1 no longer names all its records and groups in one value of a statement, which many records with several groups could make longer than D1 takes.
