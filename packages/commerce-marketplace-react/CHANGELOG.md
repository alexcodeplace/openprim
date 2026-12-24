# @openprim/commerce-marketplace-react

## 0.1.6

### Patch Changes

- Updated dependencies [79e8fef]
- Updated dependencies [02d5be3]
- Updated dependencies [942021e]
- Updated dependencies [64b5a99]
- Updated dependencies [37b7830]
- Updated dependencies [b30196f]
- Updated dependencies [e06f56a]
- Updated dependencies [942021e]
- Updated dependencies [67bf27f]
  - @openprim/commerce-catalog@0.1.6
  - @openprim/commerce-marketplace@0.2.0
  - @openprim/ledger@0.2.0
  - @openprim/commerce-orders@0.4.0
  - @openprim/commerce-orders-react@0.2.1

## 0.1.5

### Patch Changes

- Updated dependencies [a405a2e]
  - @openprim/commerce-orders@0.3.0
  - @openprim/commerce-orders-react@0.2.0
  - @openprim/commerce-marketplace@0.1.7

## 0.1.4

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.
- Updated dependencies [3dd68e8]
- Updated dependencies [858f6e4]
- Updated dependencies [1ef2100]
  - @openprim/commerce-catalog@0.1.5
  - @openprim/commerce-catalog-react@0.1.3
  - @openprim/commerce-marketplace@0.1.6
  - @openprim/commerce-orders@0.2.2
  - @openprim/commerce-orders-react@0.1.4
  - @openprim/ledger@0.1.7

## 0.1.3

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
- Updated dependencies [c826ae4]
  - @openprim/commerce-catalog-react@0.1.2
  - @openprim/commerce-catalog@0.1.4
  - @openprim/commerce-marketplace@0.1.5
  - @openprim/commerce-orders-react@0.1.3
  - @openprim/commerce-orders@0.2.1
  - @openprim/ledger@0.1.6

## 0.1.2

### Patch Changes

- Updated dependencies
- Updated dependencies
  - @openprim/commerce-marketplace@0.1.4
  - @openprim/commerce-orders@0.2.0
  - @openprim/commerce-orders-react@0.1.2

## 0.1.1

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/commerce-catalog-react@0.1.1
  - @openprim/commerce-catalog@0.1.3
  - @openprim/commerce-marketplace@0.1.3
  - @openprim/commerce-orders-react@0.1.1
  - @openprim/commerce-orders@0.1.3
  - @openprim/ledger@0.1.4

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.2.2

#### Patch Changes

- Updated dependencies [24d17e0]
  - `commerce-marketplace` (0.4.0)

### 0.2.1

#### Patch Changes

- Updated dependencies [f014ef8]
- Updated dependencies [7caf0a0]
- Updated dependencies [cd36b8b]
  - `commerce-marketplace` (0.3.0)
  - `commerce-catalog` (0.3.0)
  - `commerce-catalog-react` (0.1.1)
  - `commerce-orders` (0.3.2)

### 0.2.0

#### Minor Changes

- e307434: Add owner-isolated seller workspace bindings for original native balances, shipping and reviewed payout requests.

#### Patch Changes

- Updated dependencies [5cfc433]
- Updated dependencies [5f09180]
- Updated dependencies [7e1eb26]
- Updated dependencies [cee623c]
- Updated dependencies [7617971]
- Updated dependencies [1b6a9c5]
- Updated dependencies [684b8b9]
- Updated dependencies [a917cb1]
  - `commerce-orders` (0.3.0)
  - `commerce-orders-react` (0.1.0)
  - `commerce-marketplace` (0.2.0)

### 0.1.4

#### Patch Changes

- d5e833c: Add a seller-owned atomic listing capability composing catalog variants and existing inventory. Validate ownership on each resource, preserve SKU identity, reject stock edits below buyer commitments and contain failures within authentic database transactions. Update dependent wire fixtures for explicit variant status.
- Updated dependencies [889bb72]
- Updated dependencies [d5e833c]
- Updated dependencies [d5e833c]
  - `commerce-orders` (0.2.0)
  - `commerce-catalog` (0.2.0)
  - `commerce-catalog-react` (0.1.0)
  - `commerce-marketplace` (0.1.0)
  - `commerce-orders-react` (0.0.2)

### 0.1.3

#### Patch Changes

- `commerce-catalog` (0.1.3)
  - `commerce-marketplace` (0.0.4)
  - `commerce-orders` (0.1.5)

### 0.1.2

#### Patch Changes

- Updated dependencies [1fd8651]
- Updated dependencies [801cad3]
  - `commerce-marketplace` (0.0.3)
  - `commerce-orders` (0.1.4)
  - `commerce-catalog` (0.1.2)

### 0.1.1

#### Patch Changes

- `commerce-catalog` (0.1.1)
- `commerce-marketplace` (0.0.2)
- `commerce-orders` (0.1.3)

### 0.1.0

#### Minor Changes

- eb95d25: Initial release of `commerce-marketplace-react`: headless React vendor-dashboard adapter over the `commerce-marketplace` core. Exports `MarketplaceProvider`, `useVendorProfile`, `useVendorOrders`, `useApplyAsVendor` (call-time optimistic + last-write-wins + reset-orphan), `useCreateVendorProduct`, `useUpdateVendorProduct`, revive helpers, and typed error guards. IDOR-clean client seam — `vendorId` derivation is host-endpoint responsibility, never a client param.
