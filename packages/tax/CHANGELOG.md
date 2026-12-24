# @openprim/tax

## 0.2.1

### Patch Changes

- 37b7830: One place turns our errors into answers for your visitors:
  
  ```ts
  import { errorResponse } from '@openprim/util/errors'
  
  app.onError((error) => errorResponse(error, texts))
  ```
  
  - Every answer has the same shape: `{ error: { code, message, fields: [{ field, code, message }] } }`.
  - `texts` is your own list from code to text. Visitors never read our messages.
  - Each error that a visitor may know about has its status now. Everything else is a 500 without details.
  - `publicError(error)` gives you the code, the status and the fields if you write the answer yourself.
  
  Your own checks, such as `isOrderNotFoundError`, work as before.

## 0.2.0

### Minor Changes

- 14d2d0d: Tax for a checkout, by country, state and product category. Three new import paths, and nothing that exists changes:
  
  - `@openprim/tax/calculator`: the one function a checkout asks for tax. `calculateTax` checks the question and the answer, and `splitRefund` splits a refund into price and tax with the numbers of the sale.
  - `@openprim/tax/own-rates`: `ownRates([...])` from rates you keep yourself, with states, reduced rates, start dates and several taxes at once, such as GST and QST. A place nobody configured is an error, never a silent zero. `knownRates` has the Israeli, German and French rates.
  - `@openprim/tax/stripe`: `stripeTax({ secretKey })` calculates with Stripe Tax, reports the sale after the payment and reverses it on refunds, whoever takes the payment. When Stripe is not available, it fails with a retryable error.

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.

## 0.1.4

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- c8558d1: Installing this package no longer installs `@openprim/db` and `drizzle-orm`. If your own code imports them, run `npm install @openprim/db drizzle-orm`.

## 0.1.3

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/db@0.3.1

## 0.1.2

### Patch Changes

- Updated dependencies [4aeb859]
- Updated dependencies [ca0b6bf]
  - @openprim/db@0.3.0

## 0.1.1

### Patch Changes

- Updated dependencies [d5c8c03]
- Updated dependencies [a92289a]
  - @openprim/db@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.2.3

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)

### 0.2.2

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)

### 0.2.1

#### Patch Changes

- Updated dependencies [04866bc]
  - `db` (0.6.0)

### 0.2.0

#### Minor Changes

- 7e1eb26: Add configured exact per-line discount/tax pricing and explicit net shipping in immutable order snapshots.

### 0.1.3

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)

### 0.1.2

#### Patch Changes

- Updated dependencies [1fd8651]
  - `db` (0.4.0)

### 0.1.1

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)

### 0.1.0

#### Minor Changes

- a20f6f7: Add the `./taxability` seam with `resolveTaxability` for IL domestic vs export treatment resolution above `rates-table`.

### 0.0.2

#### Patch Changes

- Updated dependencies [f895518]
  - `db` (0.2.0)

### 0.0.1

#### Patch Changes

- d72b1ba: Initial publish — first versioned release.
- Updated dependencies [d72b1ba]
  - `db` (0.0.1)
