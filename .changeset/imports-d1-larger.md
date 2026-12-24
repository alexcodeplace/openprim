---
"@openprim/content": patch
---

Imports with `startImport`:

- D1 takes much larger files. A site of a few hundred entries was the limit, and now it is about 10,000 entries, terms and versions together, each up to 1.95 MB. What an import compares, publishes and takes back needs a few statements for all rows instead of some for each. An import that you started before goes on.
- Files with terms on several levels, or with versions of several entries, are published and undone whatever ids they have. Some of them were refused with `integrity`, or could not be undone.
- Publishing on PostgreSQL writes many rows with each statement, so the site waits for a shorter time.
