# @openprim/commerce-reviews-react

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

- Updated dependencies [37b7830]
  - @openprim/commerce-reviews@0.1.6

## 0.1.3

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
  - @openprim/commerce-reviews@0.1.5

## 0.1.2

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/commerce-reviews@0.1.4

## 0.1.1

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/commerce-reviews@0.1.3

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.1.8

#### Patch Changes

- `commerce-reviews` (0.0.8)

### 0.1.7

#### Patch Changes

- `commerce-reviews` (0.0.7)

### 0.1.6

#### Patch Changes

- `commerce-reviews` (0.0.6)

### 0.1.5

#### Patch Changes

- `commerce-reviews` (0.0.5)

### 0.1.4

#### Patch Changes

- Updated dependencies [801cad3]
  - `commerce-reviews` (0.0.4)

### 0.1.3

#### Patch Changes

- `commerce-reviews` (0.0.3)

### 0.1.2

#### Patch Changes

- Updated dependencies [8abf824]
  - `commerce-reviews` (0.0.2)

### 0.1.1

#### Patch Changes

- Updated dependencies [481d86b]
  - `commerce-reviews` (0.0.1)

### 0.1.0

#### Minor Changes

- c2f710a: Initial release: headless React SSR-seed sibling over commerce-reviews (useReviewList, useRatingAggregate, own-review-optimistic useSubmitReview).
