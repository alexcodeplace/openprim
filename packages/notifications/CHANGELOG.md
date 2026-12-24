# @openprim/notifications

## 0.4.0

### Minor Changes

- deb99d6: The inbox comes with its route and its client:
  
  - `handleInbox(request, { db, origin, actor })` from `@openprim/notifications/http` answers for the list, the number of unread ones and "mark as read". `actor` says who is signed in, and a change from another website is refused.
  - `httpInbox('/api/inbox')` from `@openprim/notifications-react` is the `client` for the bell and the list.
  
  `nextCursor` of a `NotificationClient` may now be `null` after the last page, as the server sends it. A client of your own works as before.
  
  `list` of the store takes only whole numbers in a cursor and throws `InvalidCursorError` for anything else.
- 9ba731a: The inbox works on D1. `pushSchema(db)` creates the table there too, and `notificationsD1Sql()` gives the statements for a migration file.
- 0df6dea: Update these four together if your app has more than one of them.
  
  Your `headers` and `tags` reach every provider now, or `mail.send()` refuses the message before it sends anything:
  
  - Amazon SES gets your `headers`, such as `List-Unsubscribe`. It takes 15 at most, in plain ASCII, and none that it sets itself.
  - Postmark gets your `tags` as metadata: up to 10, with 20 characters in a name and 80 in a value. Brevo gets them as tags. SendGrid refuses more than 10, where the rest used to be left out.
  - Brevo gets the names of recipients apart from their addresses, up to 70 characters each.
  - A header or tag that is `undefined` is left out, and `null` is refused.
  
  An email that went out without its headers or tags before can be refused now. Check the limits above if you send through Amazon SES, Postmark, Brevo or SendGrid.
  
  Brevo gets the `idempotencyKey` where it reads it, as a UUID made from yours. Before, a second try sent the email again. Now Brevo sends nothing for a key it has had in the last 30 minutes, and `mail.send()` returns `duplicate: true`: Brevo has seen the key, which doesn't say if the first email went out. After 30 minutes a second try can send the email twice. Amazon SES, Postmark and SendGrid have no such key, and it is still left out there.
  
  `error.message` has no addresses and none of the provider's words anymore, in `@openprim/marketing/brevo` too. The words are in `error.cause`, so log the message and not the whole error. `error.status` has the status of the provider's answer, which is `error.cause.status` in `@openprim/marketing/brevo`. An invalid address is named by its place, as in `invalid address in to[1]`. If your code reads `error.message` to tell errors apart, use the status or `error.cause`. Too many requests are `retryable` at every provider.
  
  A campaign goes on after an address that is refused, and lists it in `refused` with the code `not-accepted`. Before, everybody after it got nothing. People whose email Brevo or Resend has had already are in the new list `unconfirmed`. Somebody who is on two lists gets one email. Unsubscribe links with letters such as Hebrew ones are encoded, and one that is too long or doesn't start with `https://` stops the campaign before the first email.
  
  The email channel of `@openprim/notifications` recognizes a refused message when your app has two copies of `@openprim/mail`, and doesn't try it again. An email that Brevo has had already has the status `deduped`.
- 4a081aa: `@openprim/notifications`: `notify` can send two equal events that arrive at the same moment once.
  
  - **Add `claim` and `release` to your `DedupStore` for that.** `claim` reserves an event before it is sent, and `release` gives it back when the send fails. The README has a store for Postgres that you can copy. A store with `seen` and `mark` alone works as before.
  - With `claim`, the second call gets `status: 'failed'` with `code: 'in_progress'` and `retryable: true` while the first one is sending. Another try gets `deduped`, or sends the event if the first call failed.
  - An event that went out is reported as `sent`, also when `mark` fails afterwards. You find a warning in the log then, without the recipient.
  
  `@openprim/tenancy`:
  
  - Whoever creates a team with `createMemoryTenancyStore` is its first member, with the role `owner`, and gets what that role allows. If you add the owner yourself, that still works and sets the role. If your roles have another name for it, pass `{ ownerRole: 'OWNER' }`. A test that counts the members of a new team finds one more.
  - `createTenant` throws for an empty `ownerId`, in that store and in `dbTenants`.
  - If you wrote a `TenancyStore` of your own, let `createTenant` save the owner as an active member and refuse an empty `ownerId`, and put a unique index on the slug.
  
  `@openprim/util`: `outboundFetch` has a new error code, `invalid_request`, for an address or a header that can not be sent. It is not retryable and has no `cause`. If you list all codes, add it. `readBoundedBytes` always rejects with `canceled` when its signal is aborted. The README says which addresses `outboundFetch` is for.
  
  `@openprim/ai` and `@openprim/mail`: the Google and Resend adapters don't call a request that can not be sent temporary, so it is not tried again.
- b30196f: Every package that keeps tables in Postgres can create them now, as the shop packages do:
  
  ```ts
  import { pushSchema } from '@openprim/audit'
  
  await pushSchema(db) // creates what is missing, and can run again
  ```
  
  | Import | Tables |
  | --- | --- |
  | `@openprim/affiliate` | links, referrals, entries, enrollments, payouts, transfers, fraud events |
  | `@openprim/audit` | `audit_log` |
  | `@openprim/auth/engine-custom` | `auth_users`, `user_sessions`, `service_tokens` |
  | `@openprim/auth/api-keys` | `api_keys` |
  | `@openprim/auth/oauth-provider` | `oauth_clients`, `oauth_codes`, `oauth_tokens` |
  | `@openprim/auth/engine-better-auth` | `platform_accounts`, `session`, `account`, `verification`, `jwks` |
  | `@openprim/auth/oidc-provider-better-auth` | the ones of the engine, and the seven for `oauth_…` |
  | `@openprim/entitlements` | `entitlements`, `entitlement_tier_grants` |
  | `@openprim/helpdesk` | `support_messages`, `support_state_transitions`, `support_attachments`, `sla_policies` |
  | `@openprim/jobs/db-poll`, `@openprim/jobs/outbox` | `jobs`, `outbox` |
  | `@openprim/ledger`, `@openprim/ledger/vesting` | `ledger_entries`, `wallet_balances`, `ledger_entry_vesting`, `wallet_vesting` |
  | `@openprim/menus` | `menus`, `menu_items` |
  | `@openprim/notifications/inbox` | `notifications` |
  | `@openprim/record-store/querier` | `record_store` |
  | `@openprim/tenancy/rbac-triad` | `tenancy_roles`, `tenancy_permissions`, `tenancy_role_permissions` |
  
  Several servers can call it at the same moment. It stops with an error before it changes anything in an `auth_users` or `oauth_codes` table that isn't ours.
  
  With Drizzle Kit you don't need it. The functions that return SQL text stay.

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
- Updated dependencies [2458cf4]
- Updated dependencies [5e8f440]
- Updated dependencies [0df6dea]
- Updated dependencies [b725a60]
- Updated dependencies [711cdc6]
- Updated dependencies [6aa3ecf]
- Updated dependencies [4a081aa]
- Updated dependencies [55e818d]
- Updated dependencies [37b7830]
  - @openprim/util@0.5.0
  - @openprim/mail@0.4.0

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
