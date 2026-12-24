---
"@openprim/menus": minor
---

Who changes a menu is `{ userId, capabilities }`, as in every other package, with the right `menus.manage`. Every call that writes takes `onChange`, which hears what happened and returns queries of yours. They are saved together with the change, or not at all. `saveMenu` saves a new menu and its items in one step. The key of a new menu can have 200 characters.

| Before | After |
|---|---|
| `{ id: 'user-1', canManageMenus: true }` | `{ userId: 'user-1', capabilities: ['menus.manage'] }`, which `auth.require` gives you |
| `MenuAuthorizationError`, `isMenuAuthorizationError` (`MENU_FORBIDDEN`) | `PermissionDeniedError`, `isPermissionDeniedError` from `@openprim/util/actor` (`PERMISSION_DENIED`) |
| your own transaction, with a menu call and an insert into your log | `saveMenu(db, actor, input, { onChange: ({ action, menuId, itemId, userId, at }) => [sql\`INSERT …\`] })` |
