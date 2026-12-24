# @openprim/menus-react

A menu editor for React.

More on the package page: [openprim.net/packages/menus-react](https://openprim.net/packages/menus-react)

```sh
npm install @openprim/menus-react react react-dom
```

```tsx
import { httpMenus, MenuEditor, MenuProvider } from '@openprim/menus-react'

const menus = httpMenus('/api/admin/menus')

export function MenuPage() {
  return (
    <MenuProvider client={menus}>
      <MenuEditor
        menuKey="main"
        availableTargets={[{ entityType: 'category', entityId: 'tables', label: 'Tables' }]}
      />
    </MenuProvider>
  )
}
```

To build your own screen, use `useMenus` and `useMenuTree`. [`@openprim/menus`](https://www.npmjs.com/package/@openprim/menus) stores the menus, and its `handleMenus` is the route behind `/api/admin/menus`. For routes of your own, write a `MenuClient` instead of `httpMenus`.
