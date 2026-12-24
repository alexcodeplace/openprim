# @openprim/forms-react

## 0.1.6

### Patch Changes

- Updated dependencies [5fb6bbf]
- Updated dependencies [adc7355]
- Updated dependencies [80ee5bd]
- Updated dependencies [29ec9a9]
  - @openprim/forms@0.4.0
  - @openprim/ui-primitives@0.3.0

## 0.1.5

### Patch Changes

- Updated dependencies [62793f9]
  - @openprim/forms@0.3.0

## 0.1.4

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
  - @openprim/ui-primitives@0.2.3

## 0.1.3

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/forms@0.2.4
  - @openprim/ui-primitives@0.2.2

## 0.1.2

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/forms@0.2.2
  - @openprim/ui-primitives@0.2.1

## 0.1.1

### Patch Changes

- Updated dependencies [4b55706]
- Updated dependencies [40114b6]
- Updated dependencies [8983b84]
- Updated dependencies [a92289a]
  - @openprim/ui-primitives@0.2.0
  - @openprim/forms@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.1.5

#### Patch Changes

- Updated dependencies [ff85e16]
  - `ui-primitives` (0.8.0)

### 0.1.4

#### Patch Changes

- Updated dependencies [61d13d9]
  - `ui-primitives` (0.7.0)

### 0.1.3

#### Patch Changes

- Updated dependencies [ee63372]
- Updated dependencies [5824112]
  - `forms` (0.3.0)
  - `ui-primitives` (0.6.0)

### 0.1.2

#### Patch Changes

- Updated dependencies [73e9fb9]
  - `ui-primitives` (0.5.0)
  - `forms` (0.2.3)

### 0.1.1

#### Patch Changes

- Updated dependencies [6f031c3]
  - `ui-primitives` (0.4.0)

### 0.1.0

#### Minor Changes

- a1be97c: `SubmissionsTable` gains an optional `formatDate?: (iso: string) => string` prop so the host owns date presentation (locale, ordering). Defaults to the runtime locale via `toLocaleString` — never a raw ISO string. A CMS bound to a day-month-year convention passes its own `Intl.DateTimeFormat`.

#### Patch Changes

- Updated dependencies [30fd8b2]
- Updated dependencies [267d3fb]
- Updated dependencies [4ad3505]
  - `ui-primitives` (0.3.0)
  - `forms` (0.2.0)

### 0.0.2

#### Patch Changes

- Updated dependencies [c470a10]
  - `ui-primitives` (0.2.0)

### 0.0.1

#### Patch Changes

- Updated dependencies [ed93ce1]
- Updated dependencies [d323ab5]
- Updated dependencies [9bc0255]
- Updated dependencies [5b7cc44]
  - `forms` (0.1.0)
  - `ui-primitives` (0.1.0)
