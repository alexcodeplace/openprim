# @openprim/notifications-react

## 0.3.4

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/notifications@0.6.3
  - @openprim/ui-primitives@0.4.3
  - @openprim/util@0.8.2

## 0.3.3

### Patch Changes

- b75524c: The README links to a guide on openprim.net that shows the package in a small app.
- Updated dependencies [b75524c]
  - @openprim/notifications@0.6.2
  - @openprim/util@0.8.1

## 0.3.2

### Patch Changes

- Updated dependencies [82d904d]
  - @openprim/util@0.8.0
  - @openprim/notifications@0.6.1
  - @openprim/ui-primitives@0.4.2

## 0.3.1

### Patch Changes

- Updated dependencies [6e65578]
- Updated dependencies [a6134be]
- Updated dependencies [a6134be]
  - @openprim/notifications@0.6.0
  - @openprim/util@0.7.0
  - @openprim/ui-primitives@0.4.1

## 0.3.0

### Minor Changes

- d8b6d6a: `loadMore` of `useNotifications` throws when it fails, like `markRead`, and `error` says why. `loadingMore` is true while it runs. An error shows up once: in `error` when your screen uses it, and nobody has to catch it then. Otherwise the call throws it to your `Button` or `Form`, and to the browser when nobody waits.
  
  | Before | After |
  |---|---|
  | `await loadMore()` ends well when it fails, and `error` is set | it throws, and `error` is set |
  | `useNotifications({ list, unreadCount, markRead })` with a client that is made in the component | make it once, outside the component |
  | `list` of your own `NotificationClient` may leave out `nextCursor` at the end | `nextCursor: null`. `httpInbox` does that already |
- A failed request of the inbox throws an `HttpError`, as in all our clients, with `code`, `status`, `message` and `fields`.
  
  | Before | After |
  |---|---|
  | `NotificationClientError` from `@openprim/notifications-react` | `HttpError` from `@openprim/util/calls/browser`, or an error of your own in a client of your own |
  | `isNotificationClientError(error)` from `@openprim/notifications-react` | `isHttpError(error)` from `@openprim/util/calls/browser` |

### Patch Changes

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
- 8c5ba5a: The npm page of each package now says what it is for in the words that people search for, and its README starts with that.
- Updated dependencies [2cbe0b6]
- Updated dependencies [fa8c2af]
- Updated dependencies [c8d2142]
- Updated dependencies [4dd6837]
- Updated dependencies [a7b0cd5]
- Updated dependencies [ff03075]
- Updated dependencies [516809f]
- Updated dependencies [0ceb76b]
- Updated dependencies [d46a863]
- Updated dependencies [ed8b69f]
- Updated dependencies [6ec604a]
- Updated dependencies [a30a64d]
- Updated dependencies [35e76e5]
- Updated dependencies [8d5772a]
- Updated dependencies [05b6517]
- Updated dependencies [468f53e]
- Updated dependencies [c8d2142]
- Updated dependencies [c8d2142]
- Updated dependencies [8141f96]
- Updated dependencies [5036e4d]
- Updated dependencies [382e670]
- Updated dependencies [8c5ba5a]
- Updated dependencies [48154ff]
- Updated dependencies [77662a5]
  - @openprim/util@0.6.0
  - @openprim/ui-primitives@0.4.0
  - @openprim/notifications@0.5.0

## 0.2.0

### Minor Changes

- deb99d6: The inbox comes with its route and its client:
  
  - `handleInbox(request, { db, origin, actor })` from `@openprim/notifications/http` answers for the list, the number of unread ones and "mark as read". `actor` says who is signed in, and a change from another website is refused.
  - `httpInbox('/api/inbox')` from `@openprim/notifications-react` is the `client` for the bell and the list.
  
  `nextCursor` of a `NotificationClient` may now be `null` after the last page, as the server sends it. A client of your own works as before.
  
  `list` of the store takes only whole numbers in a cursor and throws `InvalidCursorError` for anything else.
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

- Updated dependencies [deb99d6]
- Updated dependencies [9ba731a]
- Updated dependencies [0df6dea]
- Updated dependencies [4a081aa]
- Updated dependencies [37b7830]
- Updated dependencies [b30196f]
- Updated dependencies [80ee5bd]
- Updated dependencies [29ec9a9]
  - @openprim/notifications@0.4.0
  - @openprim/ui-primitives@0.3.0

## 0.1.6

### Patch Changes

- Updated dependencies [62793f9]
  - @openprim/notifications@0.3.0

## 0.1.5

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
  - @openprim/ui-primitives@0.2.3

## 0.1.4

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/notifications@0.2.4
  - @openprim/ui-primitives@0.2.2

## 0.1.3

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/notifications@0.2.2
  - @openprim/ui-primitives@0.2.1

## 0.1.2

### Patch Changes

- 8d02d45: `@openprim/jobs/do-runner`: a `JobRunnerDO` can set how long it may wait while nothing is ready. Override the new `maxIdleDelayMs()`, and the default `nextDueAt()` doubles its delay from `REARM_DELAY_MS` (1.5 s) up to that limit for each tick in a row that found nothing; a tick that found work, or that threw, goes back to 1.5 s. The limit is also how late a job scheduled for later can start, so it depends on the jobs: a minute can suit jobs scheduled to the minute, not jobs scheduled to the second. **Runners that do not set it are unchanged**: they tick every 1.5 s while `hasBacklog()` is true. Overriding `nextDueAt()` with the earliest due time stays exact.
  
  With a limit above 1.5 s, `nudge()` without an argument brings a backed-off alarm forward to now, also on a fresh instance after an eviction, but never closer than 1.5 s after the last tick, so a `nudge()` on every request wakes the runner no more often than before. If the alarm it moves was set by `nudge(at)`, its time is remembered in memory and armed again.
  
  `@openprim/notifications-react`: `useNotifications({ pollMs })` no longer polls from a hidden tab. A poll that comes due while the tab is hidden is sent once when the tab is visible again, and polling continues every `pollMs` from there. A poll that comes due while the last one is unanswered is skipped, so there is never more than one poll request at a time. In a visible tab the schedule is unchanged. A client whose `unreadCount()` throws synchronously now sets `error` instead of raising an uncaught exception.
- @openprim/notifications@0.2.1

## 0.1.1

### Patch Changes

- Updated dependencies [4b55706]
- Updated dependencies [40114b6]
- Updated dependencies [c4abba1]
- Updated dependencies [a92289a]
  - @openprim/ui-primitives@0.2.0
  - @openprim/notifications@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.0.8

#### Patch Changes

- Updated dependencies [ff85e16]
  - `ui-primitives` (0.8.0)

### 0.0.7

#### Patch Changes

- Updated dependencies [61d13d9]
  - `ui-primitives` (0.7.0)

### 0.0.6

#### Patch Changes

- Updated dependencies [5824112]
  - `ui-primitives` (0.6.0)
  - `notifications` (0.1.4)

### 0.0.5

#### Patch Changes

- Updated dependencies [73e9fb9]
  - `ui-primitives` (0.5.0)
  - `notifications` (0.1.3)

### 0.0.4

#### Patch Changes

- Updated dependencies [6f031c3]
  - `ui-primitives` (0.4.0)

### 0.0.3

#### Patch Changes

- Updated dependencies [30fd8b2]
- Updated dependencies [4ad3505]
  - `ui-primitives` (0.3.0)

### 0.0.2

#### Patch Changes

- Updated dependencies [c470a10]
  - `ui-primitives` (0.2.0)

### 0.0.1

#### Patch Changes

- Updated dependencies [f145c36]
- Updated dependencies [d323ab5]
- Updated dependencies [9bc0255]
- Updated dependencies [5b7cc44]
  - `notifications` (0.1.0)
  - `ui-primitives` (0.1.0)
