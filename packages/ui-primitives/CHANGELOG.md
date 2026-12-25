# @openprim/ui-primitives

## 0.4.3

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/ui-tokens@0.3.1
  - @openprim/util@0.8.2

## 0.4.2

### Patch Changes

- Updated dependencies [82d904d]
  - @openprim/util@0.8.0

## 0.4.1

### Patch Changes

- Updated dependencies [a6134be]
  - @openprim/util@0.7.0

## 0.4.0

### Minor Changes

- c8d2142: A calendar gives back what somebody picked: with `mode="range"` the range, with `mode="multiple"` all days. The first click starts a range, the second ends it, also when it is an earlier day, and the next one starts again. Without a `value` the calendar remembers it itself, and it opens at the month of the chosen day.
  
  | Before | After |
  |---|---|
  | `<Calendar selected={day} onSelect={setDay} />` | `<Calendar value={day} onValueChange={setDay} />` |
  | `<Calendar mode="range" selected={range} onSelect={(day) => /* work out the range */} />` | `<Calendar mode="range" value={range} onValueChange={setRange} />` |
  | `<Calendar mode="multiple" selected={days} onSelect={(day) => /* add or leave out */} />` | `<Calendar mode="multiple" value={days} onValueChange={setDays} />`. An empty list when there is none left |
- 4dd6837: `Select`, `RadioGroup`, `CheckboxGroup`, `Checkbox` and `Switch` take their label, their choices, a hint and an error, so a field is one line:
  
  ```tsx
  <Select label="Home page" options={pages} value={slug} onValueChange={setSlug} placeholder="Choose a page" />
  ```
  
  A value can be an empty text or a number, and you get back the type of your options. Give a control a `name`, and a form sends its value.
  
  | Before | After |
  |---|---|
  | `<Select value={v} onValueChange={set}><SelectTrigger aria-label="Fruit"><SelectValue placeholder="Choose" /></SelectTrigger><SelectContent><SelectItem value="apple">Apple</SelectItem></SelectContent></Select>` | `<Select label="Fruit" value={v} onValueChange={set} placeholder="Choose" options={[{ value: 'apple', label: 'Apple' }]} />` |
  | `SelectTrigger`, `SelectValue`, `SelectContent`, `SelectItem`, `SelectGroup`, `SelectLabel`, `SelectSeparator`, `SelectScrollUpButton`, `SelectScrollDownButton` | gone. `Select` does it with `options`. A `className` goes to the button that opens the list |
  | a word of your own for an empty value | `{ value: '', label: 'Standard' }` |
  | `<RadioGroup aria-label="Plan"><label><Radio value="free" /> Free</label></RadioGroup>` | `<RadioGroup label="Plan" options={[{ value: 'free', label: 'Free' }]} />` |
  | `Radio`, `RadioProps` | gone |
  | `<label><Checkbox checked={on} onCheckedChange={(v) => set(v === true)} /> News</label>` | `<Checkbox label="News" checked={on} onCheckedChange={set} />`. You get `true` or `false` |
  | a list of `Checkbox` with the chosen values in an array | `<CheckboxGroup label="News" options={options} value={values} onValueChange={setValues} />` |
  | `<ColorPicker onChange={set} />`, `<FontPicker onChange={set} />`, `<PalettePicker onChange={set} />` | `onValueChange={set}`. They take `label`, `hint` and `error`, too |
  | `<Input onChange={(event) => set(event.target.value)} />`, and the same for `Textarea` | `<Input onValueChange={set} />`. `onChange` still gives the event |
  
  - `Field` takes a `name` and gives it to its control.
  - The box of a `Checkbox` is smaller, and the area to click is as large as before.
- a7b0cd5: Save, wait and ask without code of your own around it.
  
  - `<Form done="Profile saved" onSubmit={(data) => api.put('/profile', …)}>` sends once, and shows what went wrong. An error for a field stands at the field with that `name`, which gets the focus.
  - `<Button done="Entry moved to the trash" onClick={() => api.post(…)}>` is busy until the promise ends, and shows a message when it has worked or failed.
  - `<ConfirmButton question="Delete this entry for good?" onConfirm={…}>` asks first, and stays open with the error when it fails. When it is gone with the row that it deleted, the keyboard goes on at the next row, or where `focusAfter` says.
  
  **What you may have to look at**
  
  - A `Button` now waits for every `onClick` that gives back a promise, and with a `ToastProvider` it shows its error. The error of one of our hooks it leaves to you when your screen uses `error`. For an error of your own that you show yourself, give nothing back: `onClick={() => void save()}`. The README says who shows what.
  - Messages that you make with `toast()` are a little wider at the end, so that the text leaves room for the button that closes them.
- ff03075: People choose light, dark, or like their computer, and the browser remembers it. `<ColorModeToggle />` is the switch, and `colorModeScript` in the head of your pages sets the choice before the page shows, so it never flashes in the other colors. For a switch of your own there are `getColorMode`, `setColorMode` and `subscribeToColorMode` in `@openprim/ui-tokens`.
- a30a64d: One package to install, one place to import from, and one line of styles.
  
  `npm install @openprim/ui-primitives` brings Radix, the calendar and the list library along. Everything comes from the main path, and your bundler takes only what you use. The text editors live together in `@openprim/ui-editor`, and the Astryx components have a package of their own, `@openprim/ui-astryx`.
  
  | Before | After |
  |---|---|
  | `import { Button } from '@openprim/ui-primitives/radix'` | `import { Button } from '@openprim/ui-primitives'` |
  | `import { Button } from '@openprim/ui-primitives/Button'`, and the same for every other component | `import { Button } from '@openprim/ui-primitives'` |
  | `import { cn, surface } from '@openprim/ui-primitives/cva'` | `import { cn, surface } from '@openprim/ui-primitives'` |
  | `import { DirectionProvider, useDirection } from '@openprim/ui-primitives/direction'` | `import { DirectionProvider, useDirection } from '@openprim/ui-primitives'` |
  | `import { VirtualList } from '@openprim/ui-primitives/virtual'` | `import { VirtualList } from '@openprim/ui-primitives'` |
  | `import { EditorWidget, isEditorWidgetError } from '@openprim/ui-primitives/editor-widget'`, and its types | the same names from `@openprim/ui-editor` |
  | `<EditorWidget onChange={setHtml} ariaLabel="Body" ariaDescribedBy="hint" />` | `<EditorWidget onValueChange={setHtml} aria-label="Body" aria-describedby="hint" />` |
  | `<RichTextEditor onChange={setHtml} aria-label="Body" />` | `<RichTextEditor onValueChange={setHtml} aria-label="Body" />` |
  | `import { Selector } from '@openprim/ui-primitives/astryx'` | `import { Selector } from '@openprim/ui-astryx'`, after `npm install @openprim/ui-astryx` |
  | `import { installAnchorPositioningFallback } from '@openprim/ui-primitives/astryx/positioning'` | `import { installAnchorPositioningFallback } from '@openprim/ui-astryx'` |
  | `anchorPositioningSupport` and its types from `@openprim/ui-primitives/astryx/positioning` | the same names from `@openprim/ui-astryx` |
  | `labelIdOf(id)` from `/Field` | `useFieldControl()?.labelId` |
  | `FieldContext` and the type `FieldControlState` from `/Field` | `Field` gives the values and `useFieldControl()` reads them. The type is `NonNullable<ReturnType<typeof useFieldControl>>` |
  | the types `ToastTone` and `ToastVariantProps` from `/Toast` | `NonNullable<ToastOptions['tone']>` from `@openprim/ui-primitives` |
  | the type `TabsTriggerWithBadgeProps` from `/Tabs` | `ComponentProps<typeof TabsTriggerWithBadge>`, with `ComponentProps` from `react` |
  | `npm install @openprim/ui-primitives react-day-picker @radix-ui/react-select …` | `npm install @openprim/ui-primitives`. Remove the `@radix-ui/*` packages, `react-day-picker` and `@tanstack/react-virtual` unless you import them yourself |
  | `@source '…/@openprim/ui-primitives/dist/**/*.js'`, `@import '@openprim/ui-tokens/base.css'` and `@import '@openprim/ui-tokens/theme.css'` | `@import '@openprim/ui-primitives/styles.css'`, after `@import 'tailwindcss'` |
  
  In Astro, give `client:load` and the like a file of your own, for example `src/components/ColorMode.ts` with `export { ColorModeToggle as default } from '@openprim/ui-primitives'`. Straight from the package, the page loads all components with it, the calendar too.
  
  The text editors now have a border, spacing and buttons in your colors. They need `@import '@openprim/ui-editor/styles.css'` for it, also when you use the form of `@openprim/content-react`.
- 35e76e5: Pick one or several entries from a list that is too long to show: `<Combobox label="Authors" multiple load={({ query, cursor }) => api.get('/authors', { query: { query, cursor } })} value={authors} onValueChange={setAuthors} />`. With `options` it searches in a list that you have already.
  
  | Before | After |
  |---|---|
  | `<AsyncOptionSearch source={{ search }} onChoose={add} selectedKeys={keys} label="Users" />` from `@openprim/fields-react` | `<Combobox multiple load={search} value={users} onValueChange={setUsers} label="Users" />` from `@openprim/ui-primitives` |
  | options with `{ key, label, value, description }` | `{ value, label, description }`, where `value` is the text that was `key`. Everything else in an option comes back with it |
  | `search({ query, cursor, limit, signal })`, with `cursor: null` for the first page | `load({ query, cursor, signal })`, without a `cursor` for the first page. How many you send is up to you |
  | `minQueryLength={2}` | give back an empty page: `load={({ query }) => query.length < 2 ? { items: [], nextCursor: null } : …}` in an `async` function |
  | the types `AsyncFieldOption`, `AsyncFieldOptionPage`, `AsyncFieldOptionRequest`, `AsyncFieldOptionSource` and `AsyncOptionSearchProps` | `ComboboxOption`, `ComboboxRequest` and `ComboboxProps` |
  
  `@openprim/fields-react` no longer needs `@openprim/ui-primitives`.
- c8d2142: `QueryBoundary` takes what `useLoad`, `useList` and the list hooks of our packages give back, beside `useQuery` of TanStack Query: `<QueryBoundary query={orders} title="Orders">{(items) => …}</QueryBoundary>`. A list with a next page gets the button "Show more". `skeleton` can be left out, `empty` is for a list without items, and `texts` has the words for another language.
  
  | Before | After |
  |---|---|
  | `staleErrorFallback={…}` | gone. The error stands below the old data, with "Try again" |
  | the button "Retry", and the headline "Something went wrong" | "Try again", and "Orders couldn't load" with `title="Orders"`. Your own: `texts={{ retry: 'Retry', failed: 'Something went wrong' }}` |
  | the error takes the focus | the focus stays where somebody works. It comes back to the region only when the button that had it is gone |
- c8d2142: A table takes its options as plain props: `<DataTable caption="Errors" rows={errors} rowId="code" columns={columns} sortable search="Search errors" pageSize={20} />`. With `query={orders}` it takes what a list hook gives back, and shows waiting, errors and the button for the next page itself.
  
  | Before | After |
  |---|---|
  | `getRowId={(row) => row.code}` | `rowId="code"`, or a function. For `id` nothing |
  | `capabilities={[withSorting()]}`, and `sortable: true` on the columns | `sortable`. A column that has nothing to sort by, such as one with buttons, stays as it is. `sortable: false` leaves a column out |
  | `withSorting({ manual: true, sort, onSortChange })` | `sortable={{ manual: true, sort, onSortChange }}` |
  | `withSearch({ label: 'Search content' })` | `search="Search content"` |
  | `withSearch({ manual: true, … })` | `search={{ manual: true, … }}` |
  | `withPagination({ pageSize: 20 })` | `pageSize={20}` |
  | `withPagination({ manual: true, page, pageCount, onPageChange })` | `pagination={{ page, pageCount, onPageChange }}` |
  | `withSelection({ getRowLabel, … })` | `selection={{ … }}`. `getRowLabel` can be left out: it is "Select" and the text of the first column |
  | `withColumnResizing()`, and `resizable: true` on the columns | `resizable`. `resizable: false` leaves a column out |
  | `rows={rows} loading={loading} error={message} onRetry={reload}` | `query={{ items: rows, loading, error, reload }}`. `error` can be the `Error` itself. Old rows stay while it loads again |
  | the types `DataTableCapability`, `DataTableStaticCapability` and `DataTableSelectionCapability` | gone |
  
  An error now has the caption in its headline, for example "Orders couldn't load". `Table.Th` has `beside` for something that stands next to its button for sorting.
- 48154ff: Every text that a component brings along can be in your language. `Calendar`, `Pagination`, `ToastProvider`, `DashboardShell`, `PalettePicker`, `RichTextEditor` and `EditorWidget` take `texts`, like `QueryBoundary`, `DataTable` and `Combobox`, and `Breadcrumbs` takes a `label`. `Button`, `ConfirmButton` and `Form` have `failed` for an error without words of its own.
  
  The calendar takes the names of days and months from the browser, in the language of the page (`<html lang="de">`), and starts the week as people do there. `locale` sets another language.
  
  | Before | After |
  |---|---|
  | `Calendar` is in English on every page | it is in the language of `<html lang>`. `locale="en"` keeps it in English |
  | the head of the calendar says "Su", "Mo" | "Sun", "Mon" |
  | the row of buttons of `RichTextEditor` is named "Formatting" | "Body formatting", with the `aria-label` of the editor. Your own: `texts={{ formatting: () => 'Formatting' }}` |
  | the button for a list in `EditorWidget` shows "List" | a dot, as in `RichTextEditor`. Its name is still "Bullet list" |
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

### Patch Changes

- Updated dependencies [2cbe0b6]
- Updated dependencies [fa8c2af]
- Updated dependencies [ff03075]
- Updated dependencies [516809f]
- Updated dependencies [0ceb76b]
- Updated dependencies [d46a863]
- Updated dependencies [6ec604a]
- Updated dependencies [05b6517]
- Updated dependencies [8141f96]
- Updated dependencies [5036e4d]
- Updated dependencies [382e670]
- Updated dependencies [8c5ba5a]
- Updated dependencies [77662a5]
  - @openprim/util@0.6.0
  - @openprim/ui-tokens@0.3.0

## 0.3.0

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

### Patch Changes

- Updated dependencies [80ee5bd]
- Updated dependencies [29ec9a9]
  - @openprim/ui-tokens@0.2.0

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
