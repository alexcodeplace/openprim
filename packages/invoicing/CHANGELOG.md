# @openprim/invoicing

## 0.2.0

### Minor Changes

- 607f7fa: Morning documents no longer have your idempotency key as their description. It's only in the remarks now, as before.
  
  `createMorningDocumentReader` still finds a document whose answer was lost. For new documents it looks through the ones of the same type from the days around the request, and for earlier ones it searches the description. **If you issue more than 200 documents of one type in three days, set `pageSize: 100` and `maxPages: 20`.** Otherwise such a document stays `unknown`, and nothing is issued again.
  
  Requests to Morning don't follow redirects. One is an error, like any other answer that isn't a success.
  
  If you call `reader.read` yourself, pass `requestedAt`, the time you asked for the document. `reconcilePreparedInvoiceDocument` does it for you, and passes it to your own readers too.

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
- Updated dependencies [71f90fd]
- Updated dependencies [3eabd21]
- Updated dependencies [62d6097]
  - @openprim/db@0.4.0

## 0.1.7

### Patch Changes

- 62793f9: `drizzle-orm` is now marked as a required peer, because the main entry cannot load without it. You do not have to do anything: `@openprim/db`, which this package installs, already required it.

## 0.1.6

### Patch Changes

- 3dd68e8: Every export now also has a `default` condition, which names the same file as `import`. Tools that load through `require` find the package now. `drizzle-kit generate` is one of them: it made no tables from a schema file that re-exports ours.

## 0.1.5

### Patch Changes

- 3dd68e8: Add a homepage and keywords, so the package is easier to find on npm, and link the README to its page on openprim.net.
- Updated dependencies [3dd68e8]
  - @openprim/db@0.3.2

## 0.1.4

## 0.1.3

### Patch Changes

- de03bed: Add a description, so you can see what the package does on npm.
- de03bed: Update the README.
- Updated dependencies [4c833f6]
- Updated dependencies [de03bed]
- Updated dependencies [de03bed]
  - @openprim/db@0.3.1

## 0.1.2

### Patch Changes

- 8567d13: Add `@openprim/util/outbound-fetch`: one outbound request with `redirect: 'manual'` (Cloudflare Workers refuse `redirect: 'error'` with a TypeError before any request), any 3xx or opaque redirect turned into `OutboundFetchError('redirect')` without following it, an optional request deadline (ended when the response arrives) and caller signal, bounded body reads with their own deadline (`remainingMs` gives what is left of a budget), deadlines that hold against a transport ignoring its signal and are refused above 2^31 - 1 ms (`OUTBOUND_MAX_TIMEOUT_MS`), typed `network` / `deadline` / `canceled` failures, an injectable fetch, and bounded body reads (16 MiB by default). The Google adapter (models.list and generateContent), the Resend adapter, the PayPal payout, subscription and refund requests and the Morning document reader now send through it, so they work inside Workers; before, every one of their requests failed there. The Google adapter also maps an HTTP 400 naming an invalid key (reason `API_KEY_INVALID` or "API key not valid") to `AuthError`, and a redirect to `FatalError`. A redirect answer to Resend is a non-retryable `MailProviderError`.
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

### 0.5.3

#### Patch Changes

- Updated dependencies [44d1826]
  - `db` (0.8.0)

### 0.5.2

#### Patch Changes

- Updated dependencies [0f39d07]
- Updated dependencies [9dd4758]
  - `db` (0.7.0)

### 0.5.1

#### Patch Changes

- fb4bbe0: Reject in-range minor amounts that the existing Morning JSON-number boundary cannot preserve exactly, before any credential or document request. Keep representable amounts and original native source behavior unchanged.

### 0.5.0

#### Minor Changes

- 838070b: Add bounded original-only Morning document observation for native reconciliation and searchable original-key metadata, without another issuance or copied money protocol.

#### Patch Changes

- `db` (0.6.1)

### 0.4.1

#### Patch Changes

- Updated dependencies [04866bc]
  - `db` (0.6.0)

### 0.4.0

#### Minor Changes

- 0341477: Bind documents to original issuer/source content, cap linked credit notes and support read-only uncertain-result recovery.
- 23cbc81: Add verified encrypted issuer credential connections with original owner-scoped replay and redacted views.

### 0.3.0

#### Minor Changes

- 46cf90b: Add core payment evidence types and validation for receipts and invoice-receipts, including exact bigint total checks and typed `PAYMENT_EVIDENCE_REQUIRED` and `PAYMENT_TOTAL_MISMATCH` errors. Morning receipt issuance now emits payment rows instead of returning the pre-1.0.0 `UNSUPPORTED` refusal.
  
  Morning / GreenInvoice API `payment[].type` enum: cash = 1, cheque = 2, credit_card = 3, bank_transfer (electronic fund transfer) = 4, PayPal = 5, payment app (Bit etc.) = 10, other = 11; also documented: unpaid = -1, deduction at source = 0. Source: the GreenInvoice/Morning API enum as mirrored in the open-source client `yanivps/green-invoice` (`green_invoice/models.py`: PaymentType, DocumentType, PaymentCardType, PaymentDealType, IDocumentPayment fields date,type,price,currency,currencyRate,bankName,bankBranch,bankAccount,chequeNum,accountId,transactionId,cardType,cardNum,dealType,numPayments,firstPayment), read 2026-09-04; the official reference is https://developers.morning.co/api (Documents → Add document → payment) — it returned 404 from our network on 2026-09-04, so the mirror is the cited source.
  
  Document type codes there match the repo's existing 305/320/330/400 table (receipt = 400, tax invoice receipt = 320, receipt for donation = 405).

### 0.2.3

#### Patch Changes

- Updated dependencies [f498d41]
  - `db` (0.5.0)

### 0.2.2

#### Patch Changes

- 1fd8651: Make the D1 atomicity capability truthful and stop advertising an interactive transaction the driver does not have.

  `db` — `createD1Client` no longer exposes a `transaction` member or `TransactionIdentity`, and is no longer assignable to `TransactionalDatabase`. Cloudflare D1 has no interactive transaction callback API, so the previous shape was a false claim that failed at runtime with `Failed query: begin`; D1 gets a typed atomic batch seam over exactly one real `binding.batch(...)` call instead. Genuinely transactional adapters (Postgres) keep the callback-minted transaction, exact identity semantics and rollback.

  The transaction handle splits in two: `Transaction<S>` is now the dialect-neutral mutation handle (`execute()` only), while the Postgres query-builder surface (`select`/`insert`/`update`/`delete`) lives on `PostgresTransaction<S>`. Callers that use query builders inside a transaction must type against `PostgresTransaction<S>`.

  `withTransactionIdentity` becomes public API. It was marked internal, yet every package's real-Postgres harness needs it to produce a value satisfying `TransactionalDatabase`, and three packages had resorted to importing it through a relative path into `db/src` — which breaks the moment these packages are consumed as published `dist`. Consumers that build their own driver client now have a supported way to brand it.

  Every downstream consumer is migrated: transaction parameters re-annotated, PG test harnesses branded through the public helper or rebuilt on the first-party adapters, and `PgliteTransactionalDatabase` now declares the `$client` the driver actually attaches.

  Two latent defects surfaced and are fixed, both the same shape — code reading one result shape through a cast that hid the mismatch from the compiler:

  - `content` — `taxonomy.ts` read `result.rows` behind an `as { rows?: unknown[] }` cast, so `isInSubtree` always returned false and the depth-cap query never matched. `moveTerm` would accept a parent inside its own subtree (creating a cycle) and allow a subtree past the depth cap, raising no error.
  - `affiliate` — `maturity-sweep.ts` cast every `execute()` result to `{ rows }`. Its opening probe short-circuits the sweep when empty, so on a handle returning the other shape the sweep silently promoted nothing and moved no money.

  Both now normalize both shapes rather than casting to one: `execute()` yields a plain row array inside a platform-wrapped transaction and the driver's `{ rows }` envelope on an unwrapped handle, and consuming code must tolerate either.

  Breaking at the seam, released as minor: these packages are pre-1.0.0 and stay 0.x until the deliberate public release.
- Updated dependencies [1fd8651]
  - `db` (0.4.0)

### 0.2.1

#### Patch Changes

- Updated dependencies [df32439]
  - `db` (0.3.0)

### 0.2.0

#### Minor Changes

- 15b26e8: M6 claim-release discipline: release only on definitively-not-issued failures (InvoiceError.issued discriminator), provider_called_at phase stamp gates stale-claim reclaim, ambiguous stale claims surface typed RECONCILE_REQUIRED instead of re-issuing. invoice_document consumers must add the provider_called_at timestamptz NULL and claim_token text NULL columns.
- 999a616: BREAKING (mislabeled patch in 0.1.1): Morning provider now targets the real GreenInvoice v1 API — MorningCredentials drops companyId, createDocument drops the credentials parameter, default endpoints changed. This corrective minor adds: idempotency key stamped into document remarks (M3), legal serial mapped from response number, safe-range guard on bigint-to-decimal money conversion, fail-closed typed error for payment-bearing doc types (receipt/invoice_receipt), DocumentSpec.lang. Consumers of 0.1.x must drop companyId and upgrade to >=0.2.0.

### 0.1.1

#### Patch Changes

- d2772f5: Use GreenInvoice v1 JWT authentication and document contracts for Morning invoicing.

### 0.1.0

#### Minor Changes

- 97cb2f9: Add the new invoicing core package with idempotent invoice issuance and a mock provider.

#### Patch Changes

- f07bf8b: Add the Morning invoicing adapter subpath with token exchange, document creation, and typed error handling.
