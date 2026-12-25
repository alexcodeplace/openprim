# @openprim/uploads-react

## 0.2.3

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/util@0.8.2

## 0.2.2

### Patch Changes

- Updated dependencies [82d904d]
  - @openprim/util@0.8.0

## 0.2.1

### Patch Changes

- Updated dependencies [a6134be]
  - @openprim/util@0.7.0

## 0.2.0

### Minor Changes

- d8b6d6a: The media library uses the same words as every other list, and takes its first page from your server as `initialData`. `useUpload` has the last file that arrived as `item`.
  
  | Before | After |
  |---|---|
  | `list` of your `MediaClient` answers with `{ items, cursor }`, without a `cursor` at the end | `{ items, nextCursor }`, with `null` at the end. It still gets `{ cursor, limit }` |
  | `await refresh()` of `useMediaLibrary` | `reload()`. It gives nothing back, and `loading` says when it is done |
  | `loading` of `useMediaLibrary` while the next page comes | `loadingMore` |
  | `remove(key)` ends well when it fails, and `error` is set | it throws, and `error` is set |
  | `loadMore()` ends well when it fails, and `error` is set | it throws, and `error` is set |
  | a client that is made in the component is fine | make it once, outside the component |
  | `const { uploading } = useUpload(client)` | `const { pending } = useUpload(client)` |
  
  An error shows up once: in `error` when your screen uses it, and nobody has to catch it then. Otherwise the call throws it to your `Button` or `Form`, and to the browser when nobody waits. `@openprim/util` comes along.
  
  **Make the client once,** outside your components or with `useMemo`. Another client starts again and shows nothing of the one before, so a hook that loads ends in an error that says so when the client is new in every render. If somebody else can sign in without a new page, give the screen the user as its `key`.

### Patch Changes

- 8c5ba5a: The npm page of each package now says what it is for in the words that people search for, and its README starts with that.
- Updated dependencies [2cbe0b6]
- Updated dependencies [fa8c2af]
- Updated dependencies [516809f]
- Updated dependencies [0ceb76b]
- Updated dependencies [d46a863]
- Updated dependencies [6ec604a]
- Updated dependencies [05b6517]
- Updated dependencies [8141f96]
- Updated dependencies [5036e4d]
- Updated dependencies [382e670]
- Updated dependencies [8c5ba5a]
  - @openprim/util@0.6.0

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

### 0.1.1

#### Patch Changes

- 56f7dc4: Constrain the media-library upload control to its host container so narrow admin surfaces do not overflow horizontally.

### 0.1.0

#### Minor Changes

- 5824112: Add the controlled `editor-widget` public subpath with accessible formatting, sandboxed preview, typed media insertion, and structural widget errors. Keep external controlled document replacement silent and outside undo history.
