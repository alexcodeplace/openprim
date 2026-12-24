# @openprim/menus

Navigation menus that people can nest and reorder, saved in your Postgres or Cloudflare D1. `menuLinks` gives your page the finished links, and `@openprim/menus-react` has an editor for your admin page.

More on the package page: [openprim.net/packages/menus](https://openprim.net/packages/menus)

```sh
npm install @openprim/menus @openprim/db drizzle-orm @electric-sql/pglite
```

```ts
import { addMenuItem, createMenu, getMenuTree, menuLinks, menusSchema, pushSchema, saveMenu } from '@openprim/menus'
import { createPgliteClient } from '@openprim/db/postgres/pglite'

const db = createPgliteClient({ schema: menusSchema })
await pushSchema(db) // creates the tables, once

const editor = { userId: 'user-1', capabilities: ['menus.manage'] } // `auth.require` gives you this
const menu = await createMenu(db, editor, { key: 'main', label: 'Main menu' })
const shop = await addMenuItem(db, editor, menu.id, { label: 'Shop', target: { kind: 'url', url: '/shop' } })
await addMenuItem(db, editor, menu.id, {
  parentId: shop.id,
  label: 'Tables',
  target: { kind: 'entity', entityType: 'category', entityId: 'tables' },
})

// To show it: links with { label, href, openInNew, children }
const links = await menuLinks(db, 'main', async (entityType, ids) => new Map(ids.map((id) => [id, `/${entityType}/${id}`])))

// To edit it as a whole, for example from a menu editor:
const tree = await getMenuTree(db, 'main') // { menu, items: [{ label: 'Shop', children: [...] }], version }
await saveMenu(db, editor, {
  key: 'main',
  items: [{ label: 'Shop', target: { kind: 'url', url: '/shop' } }, { label: 'Contact', target: { kind: 'url', url: '/contact' } }],
}, { version: tree?.version ?? null })
```

`saveMenu` writes the list as it is: what is not in it is removed. Give an entry the `id` of an item to keep that item. With `version` it refuses to overwrite a menu that somebody else changed since you read it, and with `null` one that somebody else created. The function you give `menuLinks` gets the ids of your records and returns their addresses. Leave out the records that a visitor may not see, and their links are left out too.

Every call that writes needs the right `menus.manage`, and takes `onChange` at its end. It hears what happened, and returns the queries that must be saved together with it, for example for an audit log. When `saveMenu` creates the menu, it hears `menu.created`, and else `menu.saved`. Only return queries in it, because D1 asks again when somebody else was faster:

```ts
await saveMenu(db, editor, input, {
  onChange: ({ action, menuId, userId }) => [sql`INSERT INTO audit (action, record, who) VALUES (${action}, ${menuId}, ${userId})`],
})
```

## The menu editor

One route is the whole server side of `MenuEditor` from [`@openprim/menus-react`](https://www.npmjs.com/package/@openprim/menus-react), in Astro, Hono or a Worker:

```ts
import { handleMenus } from '@openprim/menus/http'

export const ALL = ({ request }: { request: Request }) =>
  handleMenus(request, { db, origin: 'https://app.example.com', actor: (answer) => auth.require(request, 'editor', answer) })
```

`httpMenus('/api/admin/menus')` speaks to it from the browser. Reading and writing need the right `menus.manage`, and a change that comes from another website is refused. It takes `onChange`, too. `texts` has your words for errors, by their code.

## Databases and limits

The example runs on PGlite, a Postgres that lives inside your process. In production, use another client from `@openprim/db`: a Postgres one, or `createD1Client` for Cloudflare D1. For D1 migration files, `menusD1Sql()` gives the statements.

Links can be `http`, `https`, `mailto` or a path that starts with `/`. A menu holds up to 200 items, 5 levels deep.
