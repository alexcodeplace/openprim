# @openprim/content-react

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
