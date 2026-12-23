# @openprim/notifications

## 0.3.0

### Minor Changes

- 62793f9: Installing `@openprim/notifications` no longer installs `@openprim/db` and `drizzle-orm`. If you use `/inbox`, or your own code imports one of the two, run `npm install drizzle-orm @openprim/db` unless your `package.json` already lists them.

## 0.2.5

### Patch Changes

- 4ccf8b4: The checks on subjects, headers and names cover more input. These are refused with a `MailValidationError` before anything is sent:
  
  - A name with an `@` and a comma, a semicolon, a backslash, or a quote or parenthesis that is never closed, such as `Support @ Acme, Inc. <support@example.com>`. Without the `@`, `Acme, Inc. <support@example.com>` works as before.
  - A subject that ends in a line break. Use `subject.trim()`.
  - A custom header folded over more than one line. Write it on one.
  - An SVG inside the HTML under any of its type names, and files in an adapter that got another provider's attachments.
  
  An adapter with `attachments: null` sends plain emails. The email channel of `@openprim/notifications` marks a refused message as not retryable, because it's refused every time.
- Updated dependencies [d220c4b]
- Updated dependencies [f1ed793]
- Updated dependencies [4ccf8b4]
- Updated dependencies [387be4e]
- Updated dependencies [fe3045e]
  - @openprim/mail@0.3.0
  - @openprim/db@0.3.3

## 0.2.4

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/db@0.3.2
  - @openprim/mail@0.2.4
  - @openprim/util@0.4.2

## 0.2.3

### Patch Changes

- Web push sends only to public HTTPS addresses. Pass `allowEndpoint: isKnownPushService` to accept only the push services of the common browsers.

## 0.2.2

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Add a README with what the package does, how to install it and an example.
- Updated dependencies [e099997]
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
- Updated dependencies [2a8b580]
  - @openprim/util@0.4.0
  - @openprim/db@0.3.1
  - @openprim/mail@0.2.2

## 0.2.1

### Patch Changes

- Updated dependencies [4aeb859]
- Updated dependencies [ca0b6bf]
- Updated dependencies [56b13db]
- Updated dependencies [8567d13]
- Updated dependencies [987b8dd]
  - @openprim/db@0.3.0
  - @openprim/util@0.3.0
  - @openprim/mail@0.2.1

## 0.2.0

### Minor Changes

- c4abba1: Add `@openprim/util/template` for plain text and HTML messages. Plain-text consumers can import `render` directly from `@openprim/util/template/text`. `renderHtml` escapes `{{key}}` values in ordinary HTML text. Slots inside markup syntax, attributes or special HTML contexts raise `HtmlTemplateContextError` with code `UNSAFE_HTML_TEMPLATE_CONTEXT`. `@openprim/mail` and `@openprim/notifications` re-export both renderers.

  `notify` now escapes text slots in `template.html` and rejects invalid slot positions before delivery. Hosts that previously interpolated attributes, such as `href`, should use a context-aware renderer and pass the finished HTML. Subjects and text bodies continue to use plain-text interpolation. Both renderers use only own data properties.

### Patch Changes

- a92289a: Every export of these packages now also has a `"default"` condition pointing at the same ESM file as `"import"`. CommonJS-based loaders, such as the one drizzle-kit uses to read schema files, can now resolve them (with only `"import"` they failed with `ERR_PACKAGE_PATH_NOT_EXPORTED`). ESM consumers are unaffected.
- Updated dependencies [c4abba1]
- Updated dependencies [d5c8c03]
- Updated dependencies [a92289a]
  - @openprim/util@0.2.0
  - @openprim/mail@0.2.0
  - @openprim/db@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.1.11

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)

### 0.1.10

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)

### 0.1.9

#### Patch Changes

- Updated dependencies [d265c67]
  - `util` (0.6.0)
  - `db` (0.6.1)

### 0.1.8

#### Patch Changes

- Updated dependencies [04866bc]
  - `db` (0.6.0)

### 0.1.7

#### Patch Changes

- Updated dependencies [ef125bd]
  - `util` (0.5.0)
  - `db` (0.5.1)

### 0.1.6

#### Patch Changes

- Updated dependencies [a437c52]
  - `mail` (0.2.0)

### 0.1.5

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)

### 0.1.4

#### Patch Changes

- Updated dependencies [fd62ea1]
- Updated dependencies [1fd8651]
- Updated dependencies [801cad3]
  - `util` (0.4.0)
  - `db` (0.4.0)
  - `mail` (0.1.1)

### 0.1.3

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)

### 0.1.2

#### Patch Changes

- Updated dependencies [a708afa]
  - `util` (0.3.0)
  - `db` (0.2.2)

### 0.1.1

#### Patch Changes

- Updated dependencies [7d474ec]
  - `util` (0.2.0)
  - `db` (0.2.1)

### 0.1.0

#### Minor Changes

- f145c36: New `./inbox` subpath — persisted per-user notification records exposed as a delivery `ChannelAdapter` over the shipped `notify()` pipeline (no second send path). `createDbNotificationStore` (`list`/`unreadCount`/`markRead`, collation-safe `(createdAtMs, seq)` keyset), `notificationsTableSql` DDL, `createInboxChannel`. IDOR floor: every read user-scoped, `markRead` cross-user is a silent no-op. DoS floor: clamped list limit + capped markRead ids. Info-disclosure floor: channel `send` returns a generic error, swallowing the raw db error.

#### Patch Changes

- Updated dependencies [f895518]
- Updated dependencies [c80eaad]
- Updated dependencies [324de71]
  - `db` (0.2.0)
  - `util` (0.1.0)

### 0.0.2

#### Patch Changes

- Updated dependencies [0170476]
  - `mail` (0.1.0)

### 0.0.1

#### Patch Changes

- d72b1ba: Initial publish — first versioned release.
- Updated dependencies [d72b1ba]
  - `db` (0.0.1)
  - `mail` (0.0.1)
  - `util` (0.0.1)
