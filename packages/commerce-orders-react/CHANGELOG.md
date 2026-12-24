# @openprim/commerce-orders-react

## 0.2.1

### Patch Changes

- Updated dependencies [942021e]
- Updated dependencies [37b7830]
- Updated dependencies [e06f56a]
- Updated dependencies [942021e]
- Updated dependencies [67bf27f]
  - @openprim/commerce-orders@0.4.0

## 0.2.0

### Minor Changes

- a405a2e: Orders keep more of what the buyer saw. `getOrderById`, `listOrders` and `createOrder` return `createdAt` and `paidAt`, and each line has `title`, `paidMinor` and `taxMinor`. Give them to `createOrder` when you have them. Everything is optional, and old orders have null there.
  
  **There are new columns, so run `pushSchema` or `drizzle-kit generate` and `drizzle-kit migrate` before you deploy this version.** It changes no existing data.
  
  - `createOrder` checks that the amounts of the lines and of shipping add up to the total and the tax, and refuses the order otherwise.
  - `executeRefund` has an exact limit for lines with `paidMinor`. Other lines keep the limit they had.
  - `taxEvidence`, `shippingTaxEvidence` and `taxRef` are saved with the order, for your invoices.
  - `markFulfilled` moves a paid order to `fulfilled`. An order with a refund keeps its status.
  - `commerce-orders-react` restores the new dates, names and amounts, and still works with a server that does not send them.

### Patch Changes

- Updated dependencies [a405a2e]
  - @openprim/commerce-orders@0.3.0

## 0.1.4

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
- Updated dependencies [858f6e4]
- Updated dependencies [1ef2100]
  - @openprim/commerce-orders@0.2.2

## 0.1.3

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
- Updated dependencies [c826ae4]
  - @openprim/commerce-orders@0.2.1

## 0.1.2

### Patch Changes

- Updated dependencies
  - @openprim/commerce-orders@0.2.0

## 0.1.1

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [de03bed]
  - @openprim/commerce-orders@0.1.3

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.1.0

#### Minor Changes

- 7e1eb26: Add configured exact per-line discount/tax pricing and explicit net shipping in immutable order snapshots.

#### Patch Changes

- 684b8b9: Expose original status and error guards through a pure contract entrypoint and prevent order browser revival from loading persistence runtime.
- Updated dependencies [5cfc433]
- Updated dependencies [5f09180]
- Updated dependencies [7e1eb26]
- Updated dependencies [cee623c]
- Updated dependencies [684b8b9]
  - `commerce-orders` (0.3.0)

### 0.0.2

#### Patch Changes

- Updated dependencies [889bb72]
  - `commerce-orders` (0.2.0)

### 0.0.1

#### Patch Changes

- Updated dependencies [a9f2873]
  - `commerce-orders` (0.1.0)
