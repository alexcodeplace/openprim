# @openprim/menus

Navigation menus you can nest and reorder.

More on the package page: [openprim.net/packages/menus](https://openprim.net/packages/menus)

```sh
npm install @openprim/menus @openprim/db drizzle-orm @electric-sql/pglite
```

```ts
import { addMenuItem, createMenu, getMenuTree, menusSchema, pushSchema } from '@openprim/menus'
import { createPgliteClient } from '@openprim/db/postgres/pglite'

const db = createPgliteClient({ schema: menusSchema })
await pushSchema(db) // creates the tables, once

const editor = { id: 'user-1', canManageMenus: true }
const menu = await createMenu(db, editor, { key: 'main', label: 'Main menu' })
const shop = await addMenuItem(db, editor, menu.id, { label: 'Shop', target: { kind: 'url', url: '/shop' } })
await addMenuItem(db, editor, menu.id, {
  parentId: shop.id,
  label: 'Tables',
  target: { kind: 'entity', entityType: 'category', entityId: 'tables' },
})

const tree = await getMenuTree(db, 'main') // { menu, items: [{ label: 'Shop', children: [...] }] }
```

The example runs on PGlite, a Postgres that lives inside your process. In production, use another client from `@openprim/db`: a Postgres one, or `createD1Client` for Cloudflare D1. For D1 migration files, `menusD1Sql()` gives the statements.

Links can be `http`, `https`, `mailto` or a path that starts with `/`. For an entity target, build the link when you show the menu, and skip records the visitor can't see. A menu holds up to 200 items, 5 levels deep.
