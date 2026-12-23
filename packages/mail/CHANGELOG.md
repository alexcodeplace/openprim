# @openprim/mail

## 0.3.0

### Minor Changes

- d220c4b: Send files through Resend, Amazon SES, Postmark, Brevo and SendGrid, and pictures inside the HTML through all of them except Brevo. Import your provider's part from `@openprim/mail/attachments`, such as `resendAttachments`, and pass it to the adapter as `attachments`. File names, content types and the size of the email are checked before anything is sent.
- f1ed793: An adapter that was not given `attachments` now refuses a message with files, because the email would arrive without them. A picture inside the HTML must be an image other than SVG, and two pictures can't share a `contentId`. An email takes at most 100 files, their names count towards its size, and encoding large files is about four times faster.

### Patch Changes

- 4ccf8b4: The checks on subjects, headers and names cover more input. These are refused with a `MailValidationError` before anything is sent:
  
  - A name with an `@` and a comma, a semicolon, a backslash, or a quote or parenthesis that is never closed, such as `Support @ Acme, Inc. <support@example.com>`. Without the `@`, `Acme, Inc. <support@example.com>` works as before.
  - A subject that ends in a line break. Use `subject.trim()`.
  - A custom header folded over more than one line. Write it on one.
  - An SVG inside the HTML under any of its type names, and files in an adapter that got another provider's attachments.
  
  An adapter with `attachments: null` sends plain emails. The email channel of `@openprim/notifications` marks a refused message as not retryable, because it's refused every time.
- 387be4e: A line break in the subject, in a name or in a custom header is refused, and so is a second address inside the name of a sender or recipient, as in `other@example.com, Ada <ada@example.com>`.

## 0.2.4

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/util@0.4.2

## 0.2.3

### Patch Changes

- a154102: Installing `@openprim/mail` no longer installs `@openprim/record-store`, `@openprim/db` and `drizzle-orm`. `@openprim/mail/capture` and `@openprim/mail/testing` work as before. If your own code imports `@openprim/record-store`, run `npm install @openprim/record-store`.
- Updated dependencies [b49a97e]
  - @openprim/util@0.4.1

## 0.2.2

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- Updated dependencies [e099997]
- Updated dependencies [de03bed]
- Updated dependencies [2a8b580]
  - @openprim/util@0.4.0

## 0.2.1

### Patch Changes

- 8567d13: Add `@openprim/util/outbound-fetch`: one outbound request with `redirect: 'manual'` (Cloudflare Workers refuse `redirect: 'error'` with a TypeError before any request), any 3xx or opaque redirect turned into `OutboundFetchError('redirect')` without following it, an optional request deadline (ended when the response arrives) and caller signal, bounded body reads with their own deadline (`remainingMs` gives what is left of a budget), deadlines that hold against a transport ignoring its signal and are refused above 2^31 - 1 ms (`OUTBOUND_MAX_TIMEOUT_MS`), typed `network` / `deadline` / `canceled` failures, an injectable fetch, and bounded body reads (16 MiB by default). The Google adapter (models.list and generateContent), the Resend adapter, the PayPal payout, subscription and refund requests and the Morning document reader now send through it, so they work inside Workers; before, every one of their requests failed there. The Google adapter also maps an HTTP 400 naming an invalid key (reason `API_KEY_INVALID` or "API key not valid") to `AuthError`, and a redirect to `FatalError`. A redirect answer to Resend is a non-retryable `MailProviderError`.
- Updated dependencies [56b13db]
- Updated dependencies [8567d13]
- Updated dependencies [987b8dd]
  - @openprim/util@0.3.0

## 0.2.0

### Minor Changes

- c4abba1: Add `@openprim/util/template` for plain text and HTML messages. Plain-text consumers can import `render` directly from `@openprim/util/template/text`. `renderHtml` escapes `{{key}}` values in ordinary HTML text. Slots inside markup syntax, attributes or special HTML contexts raise `HtmlTemplateContextError` with code `UNSAFE_HTML_TEMPLATE_CONTEXT`. `@openprim/mail` and `@openprim/notifications` re-export both renderers.

  `notify` now escapes text slots in `template.html` and rejects invalid slot positions before delivery. Hosts that previously interpolated attributes, such as `href`, should use a context-aware renderer and pass the finished HTML. Subjects and text bodies continue to use plain-text interpolation. Both renderers use only own data properties.

### Patch Changes

- a92289a: Every export of these packages now also has a `"default"` condition pointing at the same ESM file as `"import"`. CommonJS-based loaders, such as the one drizzle-kit uses to read schema files, can now resolve them (with only `"import"` they failed with `ERR_PACKAGE_PATH_NOT_EXPORTED`). ESM consumers are unaffected.
- Updated dependencies [c4abba1]
- Updated dependencies [a92289a]
  - @openprim/util@0.2.0

## 0.1.0

- Initial npm release under the `@openprim` scope.

## Before the npm release

### 0.2.1

#### Patch Changes

- 9e9142d: Keep original Resend message payload and idempotency semantics over bounded fixed-origin HTTP without exposing provider diagnostics or adopting ambient configuration.

### 0.2.0

#### Minor Changes

- a437c52: Add application integration support for Better Auth GitHub/runtime/password-reset/email-verification host wiring, a Worker-safe SendGrid mail adapter, host-supplied translation fallback chains with successful-model provenance, recipient-specific RFC 8058 unsubscribe URLs, and a republish of the current uploads package surface including the R2 storage adapter.

### 0.1.1

#### Patch Changes

- 801cad3: Preserve adopter compatibility while validating the modernization against newer peer majors: Google GenAI 1/2, Cloudflare Workers types 4/5, ioredis 5/6, Postmark 4/5, and web-vitals 4-6. The implementation remains compatible with both the previous supported peer line and the newly tested line instead of forcing an unnecessary breaking peer floor.

### 0.1.0

#### Minor Changes

- 0170476: add `mail/capture` (`makeCaptureAdapter({ store: RecordStore<CapturedMail> })` — records sends verbatim to a pluggable store; D1 never enters mail) + `mail/testing` (`makeFakeMailAdapter` = capture over an in-memory record-store; assert via `.store.list()`). `record-store` is an OPTIONAL peer (`peerDependenciesMeta.optional`) — a resend-only adopter never installs it

### 0.0.1

#### Patch Changes

- d72b1ba: Initial publish — first versioned release.
