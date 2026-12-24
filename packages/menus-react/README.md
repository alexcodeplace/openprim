# @openprim/menus-react

A menu editor for React that shows a change at once and takes it back when saving fails. `@openprim/menus` stores the menus and has the route behind it.

More on the package page: [openprim.net/packages/menus-react](https://openprim.net/packages/menus-react)

```sh
npm install @openprim/menus-react react react-dom
```

```tsx
import { httpMenus, MenuEditor } from '@openprim/menus-react'

const menus = httpMenus('/api/admin/menus')

export function MenuPage() {
  return (
    <MenuEditor
      client={menus}
      menuKey="main"
      availableTargets={[{ entityType: 'category', entityId: 'tables', label: 'Tables' }]}
    />
  )
}
```

To build your own screen, use `useMenus(menus)` and `useMenuTree(menus, 'main')`. A change shows at once. When it fails, `error` says why, and the menu is as before. [`@openprim/menus`](https://www.npmjs.com/package/@openprim/menus) stores the menus, and its `handleMenus` is the route behind `/api/admin/menus`. For routes of your own, write a `MenuClient` instead of `httpMenus`.
