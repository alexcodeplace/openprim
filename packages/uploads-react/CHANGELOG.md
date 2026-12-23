# @openprim/uploads-react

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
