# @openprim/fields-react

## 0.1.6

### Patch Changes

- Updated dependencies [8e570ae]
  - @openprim/fields@0.4.0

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
- Updated dependencies [c4d5923]
- Updated dependencies [37b7830]
- Updated dependencies [80ee5bd]
- Updated dependencies [29ec9a9]
  - @openprim/fields@0.3.0
  - @openprim/ui-primitives@0.3.0

## 0.1.4

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
  - @openprim/fields@0.2.5
  - @openprim/ui-primitives@0.2.3

## 0.1.3

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/fields@0.2.4
  - @openprim/ui-primitives@0.2.2

## 0.1.2

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/fields@0.2.2
  - @openprim/ui-primitives@0.2.1

## 0.1.1

### Patch Changes

- 479fcef: Expose the current immutable Block revision and support published-only group reads. Render each existing Block at its saved revision, limit insertion to compatible bindings, and edit registered attributes through labeled controls.
- Updated dependencies [298659b]
- Updated dependencies [4b4b2a3]
- Updated dependencies [ce3b0fa]
- Updated dependencies [2adbb70]
- Updated dependencies [36ea523]
- Updated dependencies [4b55706]
- Updated dependencies [40114b6]
- Updated dependencies [2f3a805]
- Updated dependencies [aaca991]
- Updated dependencies [387dd0e]
- Updated dependencies [426a8d3]
- Updated dependencies [d8b2cdf]
- Updated dependencies [e04f47c]
- Updated dependencies [d19e8d3]
- Updated dependencies [b7546f9]
- Updated dependencies [51daefd]
- Updated dependencies [e5e1e0e]
- Updated dependencies [ee5c15d]
- Updated dependencies [531f2b1]
- Updated dependencies [d0edcc4]
- Updated dependencies [b099f9d]
- Updated dependencies [7b83c26]
- Updated dependencies [c9b2eaf]
- Updated dependencies [479fcef]
- Updated dependencies [b054b1c]
- Updated dependencies [bfac888]
- Updated dependencies [a3ea69e]
  - @openprim/fields@0.2.0
  - @openprim/ui-primitives@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.1.2

#### Patch Changes

- Updated dependencies [ff85e16]
  - `ui-primitives` (0.8.0)

### 0.1.1

#### Patch Changes

- Updated dependencies [61d13d9]
  - `ui-primitives` (0.7.0)

### 0.1.0

#### Minor Changes

- 44a0773: Add complete accessible React editing surfaces for all field families, async option sources, recursive definitions and values, Options Pages, Blocks, revision workflows, validation summaries, and adopter-defined custom field surfaces.

#### Patch Changes

- Updated dependencies [f498d41]
- Updated dependencies [c14c95f]
- Updated dependencies [8e51a00]
- Updated dependencies [d89b7e1]
- Updated dependencies [6c1383f]
- Updated dependencies [b781d60]
  - `fields` (0.2.0)

### 0.0.2

#### Patch Changes

- 1fd8651: Make the D1 atomicity capability truthful and stop advertising an interactive transaction the driver does not have.

  `db` — `createD1Client` no longer exposes a `transaction` member or `TransactionIdentity`, and is no longer assignable to `TransactionalDatabase`. Cloudflare D1 has no interactive transaction callback API, so the previous shape was a false claim that failed at runtime with `Failed query: begin`; D1 gets a typed atomic batch seam over exactly one real `binding.batch(...)` call instead. Genuinely transactional adapters (Postgres) keep the callback-minted transaction, exact identity semantics and rollback.

  The transaction handle splits in two: `Transaction<S>` is now the dialect-neutral mutation handle (`execute()` only), while the Postgres query-builder surface (`select`/`insert`/`update`/`delete`) lives on `PostgresTransaction<S>`. Callers that use query builders inside a transaction must type against `PostgresTransaction<S>`.

  `withTransactionIdentity` becomes public API. It was marked internal, yet every package's real-Postgres harness needs it to produce a value satisfying `TransactionalDatabase`, and three packages had resorted to importing it through a relative path into `db/src` — which breaks the moment these packages are consumed as published `dist`. Consumers that build their own driver client now have a supported way to brand it.

  Every downstream consumer is migrated: transaction parameters re-annotated, PG test harnesses branded through the public helper or rebuilt on the first-party adapters, and `PgliteTransactionalDatabase` now declares the `$client` the driver actually attaches.

  Two latent defects surfaced and are fixed, both the same shape — code reading one result shape through a cast that hid the mismatch from the compiler:

  - `content` — `taxonomy.ts` read `result.rows` behind an `as { rows?: unknown[] }` cast, so `isInSubtree` always returned false and the depth-cap query never matched. `moveTerm` would accept a parent inside its own subtree (creating a cycle) and allow a subtree past the depth cap, raising no error.
  - `affiliate` — `maturity-sweep.ts` cast every `execute()` result to `{ rows }`. Its opening probe short-circuits the sweep when empty, so on a handle returning the other shape the sweep silently promoted nothing and moved no money.

  Both now normalize both shapes rather than casting to one: `execute()` yields a plain row array inside a platform-wrapped transaction and the driver's `{ rows }` envelope on an unwrapped handle, and consuming code must tolerate either.

  Breaking at the seam, released as minor: these packages are pre-1.0.0 and stay 0.x until the deliberate public release.
- Updated dependencies [1fd8651]
- Updated dependencies [ee63372]
- Updated dependencies [d515db0]
  - `fields` (0.1.0)

### 0.0.1

#### Patch Changes

- `fields` (0.0.1)
