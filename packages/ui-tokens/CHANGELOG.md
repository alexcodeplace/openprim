# @openprim/ui-tokens

## 0.3.1

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.

## 0.3.0

### Minor Changes

- ff03075: People choose light, dark, or like their computer, and the browser remembers it. `<ColorModeToggle />` is the switch, and `colorModeScript` in the head of your pages sets the choice before the page shows, so it never flashes in the other colors. For a switch of your own there are `getColorMode`, `setColorMode` and `subscribeToColorMode` in `@openprim/ui-tokens`.
- 77662a5: One line of styles, and one line for your own colors:
  
  ```css
  @import 'tailwindcss';
  @import '@openprim/ui-primitives/styles.css';
  
  :root { --openprim-color-accent: #b5461f; }
  ```
  
  The buttons, lists and tabs make their shades from your colors, and the text on them stays readable. The page follows the light or dark setting of the system. A `className` on a `Button` or a `DialogContent` wins over its own looks.
  
  | Before | After |
  |---|---|
  | `base.css` alone is dark | it is light or dark, like the system. To stay dark: `<html data-mode="dark">` |
  | `themeToCss` writes the shades, for example `--openprim-accent-10` | `base.css` makes them from your colors, so it has to be on the page. The CSS of `themeToCss` has the colors, corners and sizes of text |
  | your own `color-mix` for the shades, and your own spacing | you can remove them. If you keep them, yours win |
  | `<Button size="base">`, `surface({ size: 'base' })` | `size="md"`, or nothing |
  | `<Button radius="sm">` | gone. Corners come from `--openprim-radius-md`, or from a class: `className="rounded-sm"` |
  | `<Button asChild>` or `<DialogContent asChild>` only to add a class | `<Button className="w-full">`, `<DialogContent className="p-8">` |
  | a class on `DialogTitle` and `DialogDescription` for their looks | they have a size and a color. Yours win |
  
  **What you may have to look at**
  
  - Set your variables on `:root`. They win over ours in any order, because ours have no weight.
  - The shades of the default colors are a little calmer in dark mode. With a `success`, `warning`, `danger` or `info` of your own, a button and a badge now take that color.
  - `styles.css` gives `body` your background, text color and font. It is in a cascade layer, so your own CSS wins.
  - The components write their looks with `ui:`, a variant that `styles.css` brings. Without that file they have no looks.

## 0.2.0

### Minor Changes

- 80ee5bd: Buttons, containers, dialogs and calendars look finished without styles of your own.
  
  - `Button` has space at its sides. How much depends on its `size`.
  - `Container` has the maximum width of its `size`. Without a `size` that is 56rem (`4xl`).
  - The page behind a dialog gets darker, in dark mode too. `--openprim-opacity-overlay` says how much.
  - The days of a `Calendar` stay easy to read under the mouse and when they are chosen.
  - `Tabs` work as a filter, too: a `TabsTrigger` without a `TabsContent` doesn't point to a panel for screen readers.
  
  **What you may have to look at**
  
  - Buttons are wider. You can remove side padding of your own. A class on the child of `<Button asChild>` wins over ours.
  - A page in a `Container` can be narrower than before. Pass another `size`, or `style={{ maxInlineSize: 'none' }}` for the whole width.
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

## 0.1.3

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.

## 0.1.2

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.

## 0.1.1

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.2.0

#### Minor Changes

- 2efc47b: Rename the `ThemePackage` engine type to `PaletteSet` — it is a palette VALUES bundle (palettes + shape), not a presentation package. The word "theme" is reassigned to the presentation axis. Complete the public API rename: `validateThemePackage` → `validatePaletteSet`, `makeValidThemePackage` → `makeValidPaletteSet` (test fixture). Pre-1.0.0 clean rename, no compat alias.

#### Patch Changes

- f17f1ba: Surface the pure contrast primitives `parseHex`, `relativeLuminance`, and `contrastRatio` (plus the `Rgb` type) from the `theme-engine` barrel (additive, non-breaking). Lets consumers test custom contrast thresholds (e.g. an editorial ink-on-bg floor stricter than WCAG AA) without reimplementing the WCAG math.

### 0.1.0

#### Minor Changes

- 3329241: Add the `./theme-engine` subpath: typed ThemePackage token-set contract, structural validation, WCAG-AA contrast validation (Hard floor, hex-only fail-closed) at both whole-package and single-mode (`validateContrastTokens`, the override-persist seam) grain, active-theme resolution (theme × palette × mode × overrides), DOM apply, and build-time CSS emit with a prefers-color-scheme system fallback. Adds intent foreground tokens consumption; zero runtime deps preserved.
- d323ab5: Add intent foreground tokens (`success-fg` · `warning-fg` · `danger-fg` · `info-fg`) so text/icon rendered on an intent fill (Badge/Toast/Alert) is contrast-validatable as its own token pair. Each is white (`#ffffff`) on the (now accessible) intent fills.

  A11y fix to the reference fills: `success` (#2b8a3e→#237a35) and `warning` (#e67700→#b45309) were darkened — the brighter references failed WCAG AA (4.5:1) both as text on `bg`/`surface` and as a fill carrying any foreground. All four intents now pass 4.5:1 as text on bg/surface and carry a white `-fg` ≥4.5:1. `danger`/`info` unchanged (already passing).

### 0.0.2

#### Patch Changes

- a95e5f1: Fix: the Tailwind v4 `@theme` adapter (`theme.css`) failed to compile in a consumer build — a comment delimiter closed early and leaked text into the `@theme` block, which the engine rejects (`@theme blocks must only contain custom properties or @keyframes`). The comment is corrected. Adds a regression test that compiles `base.css` + `theme.css` through the real Tailwind v4 engine, so a malformed `@theme` block fails the package's own test suite instead of only a downstream build.

  ui-primitives is republished so its `ui-tokens` dependency range accepts the fixed release.

### 0.0.1

#### Patch Changes

- 1ae2c4a: First release of the UI foundation: a themeless design-token contract (typed token unions + `--openprim-*` custom properties + a Tailwind v4 `@theme` adapter) and a set of accessible, token-driven primitives (Button, Dialog, Tabs, Select) built on Radix + CVA. Lets a downstream project install the foundation and theme it through the token contract.
