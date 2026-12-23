---
"@openprim/menus": minor
---

`menuLinks(db, key, addressesOf)` gives a menu as links that you can show. You say where your records are, and links that lead nowhere are left out.

`saveMenu(db, actor, { key, label, items }, { version })` saves a whole menu at once, and creates it when it is new. `getMenuTree` gives a `version` with the menu. Pass it along, and saving fails with a `MenuConflictError` when somebody else changed the menu meanwhile. Pass `null` when there was no menu yet.
