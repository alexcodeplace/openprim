# @openprim/menus-react

## 0.2.4

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/menus@0.3.3
  - @openprim/util@0.8.2

## 0.2.3

### Patch Changes

- Updated dependencies [82d904d]
  - @openprim/util@0.8.0
  - @openprim/menus@0.3.2

## 0.2.2

### Patch Changes

- Updated dependencies [a6134be]
  - @openprim/util@0.7.0
  - @openprim/menus@0.3.1

## 0.2.1

### Patch Changes

- cb415d5: `useMenuTree` keeps showing a change that is still being saved when the menu loads again meanwhile. When one of two changes fails, no entry of the other one goes missing.
- Updated dependencies [338591b]
- Updated dependencies [69bc953]
  - @openprim/util@0.6.1

## 0.2.0

### Minor Changes

- 90a0725: The menu editor comes with its route and its client:
  
  - `handleMenus(request, { db, origin, actor })` from `@openprim/menus/http` answers for the whole editor. Reading and writing need the right `menus.manage`, and a change from another website is refused.
  - `httpMenus('/api/admin/menus')` from `@openprim/menus-react` is the `client` for `MenuEditor`. A client of your own works as before.
- d8b6d6a: `<MenuEditor client={httpMenus('/api/admin/menus')} menuKey="main" availableTargets={…} />` needs nothing around it, and the hooks take the client as their first argument. After a new entry the menu stays on the screen, and so does the keyboard. When a menu can't be loaded, the editor says why.
  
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

### Patch Changes

- 8c5ba5a: The npm page of each package now says what it is for in the words that people search for, and its README starts with that.
- Updated dependencies [2cbe0b6]
- Updated dependencies [fa8c2af]
- Updated dependencies [8695031]
- Updated dependencies [5f82b27]
- Updated dependencies [516809f]
- Updated dependencies [0ceb76b]
- Updated dependencies [90a0725]
- Updated dependencies [ff71a31]
- Updated dependencies [d46a863]
- Updated dependencies [6ec604a]
- Updated dependencies [05b6517]
- Updated dependencies [468f53e]
- Updated dependencies [8141f96]
- Updated dependencies [5036e4d]
- Updated dependencies [382e670]
- Updated dependencies [8c5ba5a]
  - @openprim/util@0.6.0
  - @openprim/menus@0.3.0

## 0.1.5

### Patch Changes

- 29ec9a9: Dialogs open in the middle, the layout components have gaps, buttons take your accent, and more fixes in the interface packages. Update them together.
  
  **How it looks**
  
  - `DialogContent` opens in the middle of the screen, with padding, and scrolls when it is too long. Before, it had no position, and its own backdrop caught the clicks. Menus, lists and tooltips open above it.
  - `ui-tokens` has the spacing that `Stack`, `Grid`, `Cluster`, `Container`, `Divider`, `ScrollArea` and `AspectRatio` ask for: `--openprim-space-1` to `--openprim-space-24`. Without it their gaps and padding were zero.
  - `Grid` counts its columns by its own width. It had one column unless another layout component was around it.
  - The focus outline has the width and color of your tokens. The browser's own outline showed before.
  - `themeToCss` mixes the accent shades from your palette. Buttons, tabs and lists were always indigo. The default palette stays as it is.
  
  **How it works**
  
  - `SelectTrigger` and `RadioGroup` take the label, hint, error and `required` of their `Field`.
  - `Calendar` gives `onSelect` the day that was clicked, also for a range or several days. It gave the end of the range or the last day, for example when somebody clicked before the start.
  - `toast()` returns the ID that `dismiss` takes.
  - The notification list says that loading failed and offers another try, and the keyboard stays there. It said that there was nothing. When "Mark read" fails, it says so. The bell follows the list when both get the same `client`.
  - Reviews keep their `purchaseId` when your server sends it. Its type is now optional, because a public list can leave it out.
  - Entries from `useContentList` and after saving have real dates, as their type says, also when your client passes on JSON.
  - Names for screen readers and voice control contain the text that people see: calendar days, "H2" in the editor, "Notifications, 1 unread", "Mark read", "Move up", "Move down", "Remove field", "Parent blocks", "Ancestor blocks" and "Block type".
  
  **What you can remove, or have to look at**
  
  - A position and padding of your own for dialogs. Classes on the child of `<DialogContent asChild>` win over ours. CSS of your own that centers a dialog without `translate` needs `translate: none`.
  - Your own `--openprim-space-*`. They win if they are on `:root` after `base.css`.
  - Your own accent shades. They still win when they come after the CSS of `themeToCss`.
  - Gaps and padding you added because ours were missing. Now you have both.
  - `id` and `aria-*` that you passed to `SelectTrigger` by hand. They win.
  - Tests that look for the old names, for example `Move Summary up`. It is `Move up: Summary` now, and `Mark "Hello" read` is `Mark read: Hello`.
- Updated dependencies [791bf13]
- Updated dependencies [37b7830]
- Updated dependencies [b30196f]
- Updated dependencies [3f79ff0]
  - @openprim/menus@0.2.0

## 0.1.4

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
  - @openprim/menus@0.1.5

## 0.1.3

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/menus@0.1.4

## 0.1.2

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/menus@0.1.3

## 0.1.1

### Patch Changes

- 8489bd0: Show rejected menu additions in the editor and keep the unsaved label and target available for correction.
- Updated dependencies [2fe182f]
  - @openprim/menus@0.1.2

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.0.6

#### Patch Changes

- `menus` (0.0.6)

### 0.0.5

#### Patch Changes

- `menus` (0.0.5)

### 0.0.4

#### Patch Changes

- `menus` (0.0.4)

### 0.0.3

#### Patch Changes

- `menus` (0.0.3)

### 0.0.2

#### Patch Changes

- `menus` (0.0.2)

### 0.0.1

#### Patch Changes

- `menus` (0.0.1)
