# @openprim/mail

## 0.4.0

### Minor Changes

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
- 711cdc6: Send an email later and cancel it, through Resend, Brevo and SendGrid: `@openprim/mail/schedule`. Send many emails at once through Resend and Postmark, and see per message what became of it: `@openprim/mail/batch/resend` and `@openprim/mail/batch/postmark`.
- 6aa3ecf: `error.retryAfterMs` says how long to wait after too many requests, when Resend, Brevo or SendGrid names a time.
- 55e818d: Send newsletters on a broadcast stream of Postmark: `makePostmarkAdapter({ serverToken, messageStream: 'broadcast' })`. `makePostmarkBatch` takes `messageStream` too. Without it, emails go out on the stream for transactional email, as before.

### Patch Changes

- 5e8f440: A campaign through `@openprim/marketing/brevo` goes to the people whose consent has been checked, and to nobody else. `sendCampaign` reads the campaign's lists to the end, puts the people who may have it on a new list in Brevo, and sends to that list. Everybody else is in `refused`, with the people who have unsubscribed at Brevo. If anything can't be read or changed on the way, nothing is sent.
  
  What changes in your app:
  
  - Brevo gets a list for each campaign, with a name such as `Campaign 7, people with consent from lists 1, 2 (a8d6819a7c320584)`. Call `adapter.deleteFinishedCampaignLists()` once a day or so to delete the ones whose campaign is out. It leaves every other list alone.
  - `scheduleCampaign` checks too when you use Brevo, so it needs the options of `sendCampaign` as its last argument. It returns `sent` and `refused`.
  - Send or schedule a campaign again that isn't out yet, and everybody on its first lists is checked again. If nobody may get it any more, a scheduled one is suspended.
  - Call `scheduleCampaign` once more for each campaign that is scheduled when you update, so that its people are checked.
  - `createList` refuses names like the one above, because they are kept for these lists.
  - A campaign to a segment is refused, because the people in it can't be checked.
  - When Brevo asks for a pause, `sendCampaign` waits up to a minute. For a longer one it throws, with the time in `error.retryAfterMs`.
  
  `lists()` and `syncSuppression()` give you everything that is in your Brevo account, and not only the first 50.
  
  In a campaign that stops halfway, a person whose email could not be sent at all is in `remaining` and not in `unconfirmed`.
  
  `@openprim/mail` refuses an API key for Brevo, Postmark or SendGrid with letters that no request can carry, as a `MailValidationError`, so the email isn't tried again.
- b725a60: A name such as `Lovelace, Ada <ada@example.com>` goes to Postmark and Amazon SES in quotes, so a list of recipients stays as you wrote it. Names with letters outside ASCII, such as `עדה <ada@example.com>`, go to Amazon SES encoded, as its documentation asks for.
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
- Updated dependencies [2458cf4]
- Updated dependencies [4a081aa]
- Updated dependencies [37b7830]
  - @openprim/util@0.5.0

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
