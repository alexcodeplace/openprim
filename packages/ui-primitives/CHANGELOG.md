# @openprim/ui-primitives

## 0.2.3

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
  - @openprim/ui-tokens@0.1.3

## 0.2.2

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/ui-tokens@0.1.2

## 0.2.1

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Update the README.
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/ui-tokens@0.1.1

## 0.2.0

### Minor Changes

- 4b55706: Add an opt-in header-first DashboardShell layout with a labeled navigation landmark, an accessible mobile disclosure, and persistent desktop navigation while main content scrolls.
- 40114b6: Add page-scoped selection to DataTable and support submitted server search with authoritative result announcements. Pagination can display First and Last controls and announce the current page.

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.8.1

#### Patch Changes

- e47b1d8: `astryx/positioning` uses the layer's layout box. Measuring the transformed box during the opening animation shifted wide popovers in Firefox 140. The fallback also tracks anchor movement during layout shifts and scroll locks.

### 0.8.0

#### Minor Changes

- ff85e16: Add `ui-primitives/astryx/positioning` (also re-exported from `/astryx`): `installAnchorPositioningFallback()` places Astryx dropdowns, selector lists, popovers and tooltips next to their trigger in browsers without CSS anchor positioning (Firefox before 147, Safari before 26), where they opened at the window's top-left corner. It reads the inline `position-anchor`/`position-area`/`position-try-fallbacks` values Astryx writes, flips near viewport edges, mirrors in right-to-left, re-applies dropped `anchor()`/`anchor-size()` declarations, follows scroll and resize, and does nothing where the browser positions natively. Call it once on the client.

### 0.7.0

#### Minor Changes

- 61d13d9: Add explicit `/radix` and `/astryx` engine capability leaves, preserving the existing Radix primitive suite while allowing Astryx consumers to stay behind the platform package boundary.

### 0.6.1

#### Patch Changes

- 56f7dc4: Fix ramp-token references, semantic button tone state colors, and the mobile dashboard sidebar toggle so token-driven controls render with the intended foreground/background states and responsive shell behavior.

### 0.6.0

#### Minor Changes

- 5824112: Add the controlled `editor-widget` public subpath with accessible formatting, sandboxed preview, typed media insertion, and structural widget errors. Keep external controlled document replacement silent and outside undo history.

### 0.5.0

#### Minor Changes

- 73e9fb9: Add DataTable — lean data-grid core over Table/Pagination/Input with importable opt-in capabilities: withSorting (aria-sort cycle, null-last, manual mode), withSearch (cross-column filter, live result count, manual mode), withColumnResizing (pointer drag + keyboard arrows per WCAG 2.5.7, controlled/uncontrolled widths), withPagination (client slice or manual/cursor mode). A capability not passed renders zero surface and tree-shakes out. Table root gains an optional className escape hatch.

### 0.4.0

#### Minor Changes

- 6f031c3: Publish the instant-load primitives set and prove the shipped GitHub Packages artifacts resolve for adopters.

  `ui-primitives` ships the `/virtual` entrypoint for virtualized lists.

  `query-react` ships the `persist`, `prefetch`, `optimistic`, and `broadcast` subpaths used by instant-load adoption.

  `perf-react` ships the web-vitals beacon used by the install proof harness.

### 0.3.0

#### Minor Changes

- 30fd8b2: Complete the `Calendar` controlled-month contract: add `onMonthChange?(month: Date): void`, passed to all three `DayPicker` modes. A controlled `month` without a change callback left the nav arrows dead for any consumer (the host could not observe the displayed month). This is the stock react-day-picker `month`/`onMonthChange` pair — a contract completion, not an event-calendar expansion (no per-day cell rendering, no `modifiers` passthrough).
- 4ad3505: Add `PalettePicker` — a headless visual palette picker (swatch dots + live preview card) built on the existing `RadioGroup`. Caller supplies `PaletteOption[]` (`{ id, label, swatches, preview }`); the component is engine-agnostic (preview colors via explicit inline CSS vars, never ambient theme tokens) and container-query responsive. New exports: `PalettePicker`, `PalettePickerProps`, `PaletteOption`, `PalettePreview`.

#### Patch Changes

- Updated dependencies [2efc47b]
- Updated dependencies [f17f1ba]
  - `ui-tokens` (0.2.0)

### 0.2.0

#### Minor Changes

- c470a10: B2 chrome primitives: complete `Select` (Portal/Viewport + styled Content/Item, mirroring `DialogContent`) and add `Calendar` (react-day-picker, optional peer), `ColorPicker` (preset-swatch over `RadioGroup`), `FontPicker` (over the completed `Select`). New platform-owned `DateRange` type for `Calendar` range mode — keeps the optional date-library type out of the public seam.

### 0.1.0

#### Minor Changes

- d323ab5: Add admin-dashboard subset primitives: Input, Field, Textarea, Table, DashboardShell, Toast, and Badge. Token-driven CVA styling, a11y contracts per boundary spec, Radix Toast as optional peer.
- 9bc0255: Add Wave-1c chrome primitives (B1): Card, ErrorState (error/empty/503), Avatar, DropdownMenu, Tooltip (Radix-backed where an ARIA pattern exists; token-driven; a11y-floored).
- 5b7cc44: Add Wave-1b form/data primitives: Checkbox, RadioGroup+Radio, Switch, DataList, Pagination (Radix-backed where an ARIA pattern exists; token-driven; a11y-floored).

#### Patch Changes

- Updated dependencies [3329241]
- Updated dependencies [d323ab5]
  - `ui-tokens` (0.1.0)

### 0.0.2

#### Patch Changes

- a95e5f1: Fix: the Tailwind v4 `@theme` adapter (`theme.css`) failed to compile in a consumer build — a comment delimiter closed early and leaked text into the `@theme` block, which the engine rejects (`@theme blocks must only contain custom properties or @keyframes`). The comment is corrected. Adds a regression test that compiles `base.css` + `theme.css` through the real Tailwind v4 engine, so a malformed `@theme` block fails the package's own test suite instead of only a downstream build.

  ui-primitives is republished so its `ui-tokens` dependency range accepts the fixed release.

- Updated dependencies [a95e5f1]
  - `ui-tokens` (0.0.2)

### 0.0.1

#### Patch Changes

- 1ae2c4a: First release of the UI foundation: a themeless design-token contract (typed token unions + `--openprim-*` custom properties + a Tailwind v4 `@theme` adapter) and a set of accessible, token-driven primitives (Button, Dialog, Tabs, Select) built on Radix + CVA. Lets a downstream project install the foundation and theme it through the token contract.
- Updated dependencies [1ae2c4a]
  - `ui-tokens` (0.0.1)
