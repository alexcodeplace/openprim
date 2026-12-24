---
"@openprim/menus": minor
"@openprim/menus-react": minor
---

The menu editor comes with its route and its client:

- `handleMenus(request, { db, origin, actor })` from `@openprim/menus/http` answers for the whole editor. Reading and writing need the right `menus.manage`, and a change from another website is refused.
- `httpMenus('/api/admin/menus')` from `@openprim/menus-react` is the `client` for `MenuEditor`. A client of your own works as before.
