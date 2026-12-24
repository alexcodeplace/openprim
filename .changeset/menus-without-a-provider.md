---
"@openprim/menus-react": minor
---

`<MenuEditor client={httpMenus('/api/admin/menus')} menuKey="main" availableTargets={…} />` needs nothing around it, and the hooks take the client as their first argument. After a new entry the menu stays on the screen, and so does the keyboard. When a menu can't be loaded, the editor says why.

| Before | After |
|---|---|
| `<MenuProvider client={menus}><MenuEditor menuKey="main" availableTargets={targets} /></MenuProvider>` | `<MenuEditor client={menus} menuKey="main" availableTargets={targets} />` |
| `MenuProvider` and `useMenuClient` | gone |
| `const { menus } = useMenus({ initialData })` | `const { items } = useMenus(client, { initialData })` |
| `useMenuTree('main', { initialData })` | `useMenuTree(client, 'main', { initialData })` |

- Both hooks say with `pending` that a change is on its way.
- A failed `createMenu`, `updateMenu` or `updateItem` is in `error`, too. Nobody has to catch what is in `error` already.
