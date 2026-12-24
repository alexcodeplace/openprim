# @openprim/content-react

## 0.2.0

### Minor Changes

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

### Patch Changes

- Updated dependencies [c4d5923]
- Updated dependencies [cab5e36]
- Updated dependencies [29ec9a9]
  - @openprim/content@0.4.0
  - @openprim/ui-editor@0.1.4

## 0.1.5

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
  - @openprim/ui-editor@0.1.3

## 0.1.4

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/content@0.3.1
  - @openprim/ui-editor@0.1.2

## 0.1.3

### Patch Changes

- Updated dependencies
  - @openprim/content@0.3.0

## 0.1.2

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/content@0.2.2
  - @openprim/ui-editor@0.1.1

## 0.1.1

### Patch Changes

- Updated dependencies [e118e71]
- Updated dependencies [4b4b2a3]
- Updated dependencies [d5369d2]
- Updated dependencies [47da44e]
- Updated dependencies [b1d6eee]
- Updated dependencies [5ac8095]
- Updated dependencies [3042f9c]
- Updated dependencies [92cdaf0]
- Updated dependencies [ab9a1c5]
- Updated dependencies [0483c62]
- Updated dependencies [60637af]
- Updated dependencies [219b53d]
- Updated dependencies [0d4615e]
- Updated dependencies [97740ad]
- Updated dependencies [7f8a89e]
- Updated dependencies [ec3462a]
- Updated dependencies [914c3b5]
- Updated dependencies [c09bf34]
- Updated dependencies [50d7745]
- Updated dependencies [4b1cd71]
- Updated dependencies [a4d2631]
- Updated dependencies [8013085]
- Updated dependencies [46ea767]
- Updated dependencies [a92289a]
- Updated dependencies [d178fd2]
- Updated dependencies [ec1a59c]
  - @openprim/content@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.1.3

#### Patch Changes

- Updated dependencies [c073e71]
- Updated dependencies [4db49a7]
- Updated dependencies [f498d41]
- Updated dependencies [c14c95f]
- Updated dependencies [c66998c]
- Updated dependencies [54aec29]
- Updated dependencies [b781d60]
  - `content` (0.5.0)

### 0.1.2

#### Patch Changes

- Updated dependencies [a9f50dc]
- Updated dependencies [1fd8651]
- Updated dependencies [ee63372]
- Updated dependencies [b7c7f97]
- Updated dependencies [5824112]
- Updated dependencies [801cad3]
  - `content` (0.4.0)
  - `ui-editor` (0.2.0)

### 0.1.1

#### Patch Changes

- 0b96367: Publish current content React package under a new immutable version.

### 0.1.0

#### Minor Changes

- 5a8d6b7: Add a consent surface: `useConsent` (headless, SSR-safe, version-gated storage hook over an injectable `ConsentStorage` seam) and `ConsentBanner` (bare-HTML, a11y-floored, non-terminal — accept-all / reject-all of equal prominence, no pre-checked non-necessary boxes, controlled `open` for withdrawal). Composes the pure `content/privacy` parse/default logic.
- 467726d: `useContentEntry` maps `ContentEntry.terms` to `ContentInput.termIds` (replacing the removed `taxonomy` field). Test fixtures updated to the relational terms contract.
- 806205f: Add `trash`/`restore`/`remove` to the `ContentClient` seam (host fetch adapter contract; `trash`/`restore` = POST, `remove` = DELETE). Mutations reject with nested `{ error: { code, message } }` capture-on-reject semantics unchanged.

#### Patch Changes

- Updated dependencies [a24b674]
- Updated dependencies [4ff8dca]
- Updated dependencies [ba342c2]
- Updated dependencies [be159e4]
- Updated dependencies [982f03a]
  - `content` (0.3.0)
  - `ui-editor` (0.1.0)

### 0.0.2

#### Patch Changes

- Updated dependencies [e6db44b]
  - `content` (0.2.0)

### 0.0.1

#### Patch Changes

- Updated dependencies [d323ab5]
- Updated dependencies [5cd9136]
  - `content` (0.1.0)
