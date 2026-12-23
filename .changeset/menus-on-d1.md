---
"@openprim/menus": minor
---

Menus work on D1. `pushSchema(db)` creates the tables there too, and `menusD1Sql()` gives the statements for a migration file. Adding, moving, reordering and removing an item changes the whole menu at once on both databases, also when several people edit it.

`updateMenuItem` keeps `openInNew` when you change the target without it. Two edits at the same moment that change different parts of an item are both kept, and a second menu with the same key always gets `MenuValidationError`.
