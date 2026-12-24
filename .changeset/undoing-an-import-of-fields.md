---
"@openprim/fields": minor
---

Undoing an import of fields asks for the same rights as the import: to change each group, block and options page that it puts back, to change them for every type of record that uses them, and to write the values of an options page. Planning the undo asks for them, and so does the undo itself. Without one of them the call throws `access-denied` and nothing changes.

On D1, undoing an import that replaced an options page works.
