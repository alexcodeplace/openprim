# @openprim/auth-react

## 0.2.0

### Minor Changes

- 823ded4: `<AuthProvider client={client} initialUser={user}>` starts with the user that your server already found, or with `null` for nobody. The page then doesn't ask again. Without `initialUser` everything stays as it was.

### Patch Changes

- Updated dependencies [2458cf4]
- Updated dependencies [44933dc]
- Updated dependencies [de82835]
- Updated dependencies [62556e9]
- Updated dependencies [99867f1]
- Updated dependencies [0df6dea]
- Updated dependencies [84a5aea]
- Updated dependencies [37b7830]
- Updated dependencies [b30196f]
  - @openprim/auth@0.5.0

## 0.1.6

### Patch Changes

- Updated dependencies [62793f9]
  - @openprim/auth@0.4.0

## 0.1.5

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.

## 0.1.4

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
- Updated dependencies [c826ae4]
  - @openprim/auth@0.3.1

## 0.1.3

### Patch Changes

- Updated dependencies
  - @openprim/auth@0.3.0

## 0.1.2

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/auth@0.2.2

## 0.1.1

### Patch Changes

- Updated dependencies [1a8e0c5]
- Updated dependencies [25ae393]
- Updated dependencies [27e6691]
- Updated dependencies [11b440b]
- Updated dependencies [a92289a]
  - @openprim/auth@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.0.11

#### Patch Changes

- Updated dependencies [426aad4]
  - `auth` (0.11.0)

### 0.0.10

#### Patch Changes

- Updated dependencies [18203fd]
- Updated dependencies [18203fd]
  - `auth` (0.10.0)

### 0.0.9

#### Patch Changes

- Updated dependencies [b9e6de9]
  - `auth` (0.9.0)

### 0.0.8

#### Patch Changes

- Updated dependencies [d8dc966]
  - `auth` (0.8.0)

### 0.0.7

#### Patch Changes

- Updated dependencies [5f61547]
  - `auth` (0.7.0)

### 0.0.6

#### Patch Changes

- Updated dependencies [a437c52]
  - `auth` (0.6.0)

### 0.0.5

#### Patch Changes

- Updated dependencies [1fd8651]
- Updated dependencies [801cad3]
  - `auth` (0.5.0)

### 0.0.4

#### Patch Changes

- Updated dependencies [541e5a3]
  - `auth` (0.4.0)

### 0.0.3

#### Patch Changes

- Updated dependencies [76bb92b]
  - `auth` (0.3.0)

### 0.0.2

#### Patch Changes

- Updated dependencies [235a365]
  - `auth` (0.2.0)

### 0.0.1

#### Patch Changes

- Updated dependencies [5373160]
  - `auth` (0.1.0)
