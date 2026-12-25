# @openprim/realtime-react

## 0.2.2

### Patch Changes

- 1d9af99: Published by GitHub Actions with provenance: npm now shows the commit that a version was built from.
- Updated dependencies [1d9af99]
  - @openprim/realtime@0.2.2

## 0.2.1

### Patch Changes

- 8c5ba5a: The npm page of each package now says what it is for in the words that people search for, and its README starts with that.
- Updated dependencies [468f53e]
- Updated dependencies [8c5ba5a]
  - @openprim/realtime@0.2.0

## 0.2.0

### Minor Changes

- 44f46dd: `useEvent('order.paid', (event) => …)` calls you for one kind of live event. It shares the connection of the other hooks and doesn't render your component again.

## 0.1.3

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
  - @openprim/realtime@0.1.4

## 0.1.2

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/realtime@0.1.3

## 0.1.1

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [de03bed]
  - @openprim/realtime@0.1.1

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.1.0

#### Minor Changes

- fd62ea1: Add the framework-neutral shared realtime browser client, make the React package a binding over that client, and add typed config, structured logger, transport-neutral error reporter, and atomic-store idempotency utility capabilities.

#### Patch Changes

- 54ab9a4: Align realtime send types with the DOM WebSocket contract under TypeScript 6 by excluding SharedArrayBuffer-backed payloads that browsers do not accept.
- Updated dependencies [fd62ea1]
- Updated dependencies [801cad3]
- Updated dependencies [54ab9a4]
  - `realtime` (0.1.0)

### 0.0.1

#### Patch Changes

- d72b1ba: Initial publish — first versioned release.
- Updated dependencies [d72b1ba]
  - `realtime` (0.0.1)
