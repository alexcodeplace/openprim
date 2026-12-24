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
- A failed `createMenu`, `updateMenu` or `updateItem` is in `error`, too. An error shows up once: in `error` when your screen uses it, and nobody has to catch it then. Otherwise the call throws it to your `Button` or `Form`, and to the browser when nobody waits.
- **Make the client once,** outside your components or with `useMemo`. Another client starts again and shows nothing of the one before, so a hook that loads ends in an error that says so when the client is new in every render. If somebody else can sign in without a new page, give the screen the user as its `key`.
- A failed change takes back only itself, and the keyboard goes on at the next entry after one is removed.
