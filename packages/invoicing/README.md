# Invoicing

More on the package page: [openprim.net/packages/invoicing](https://openprim.net/packages/invoicing)

```sh
npm install @openprim/invoicing @openprim/db drizzle-orm
```

## Issue an invoice

```ts
import { issueInvoice, pushSchema } from '@openprim/invoicing'
import { morning } from '@openprim/invoicing/morning'

await pushSchema(db) // once, where you run your migrations
const answer = await issueInvoice(db, morning(), { apiUser, apiPass }, {
  idempotencyKey: orderId, docType: 'invoice', currency: 'ILS',
  customer: { name: 'Dana Levi', email: 'dana@example.com' },
  lineItems: [{ description: 'Blue mug', qty: 2, unitAmountMinor: 5_900n, taxTreatment: 'inclusive', vatRateBasisPoints: 1800 }],
})
if (answer.ok) console.log(answer.result.documentUrl)
else console.error(answer.error.code, answer.error.message)
```

`db` is a client of `@openprim/db`, and `apiUser` and `apiPass` are your API key at Morning. For another provider, write an
`InvoiceProvider`: an object with `issue(credential, spec)`. An `invoice_receipt` also needs `payments`, which say how it was paid.

The same `idempotencyKey` gives you the same invoice, also when two servers ask at once. If you use Drizzle's migrations, add
`invoicingSchema` to your schema instead of calling `pushSchema`.

- **Do you have a table `invoice_document` already?** `pushSchema` keeps its rows, adds the columns that are missing, and throws when the table
  doesn't fit: `idempotency_key` has to be unique. If Drizzle doesn't know your table, leave `invoicingSchema` out, or Drizzle makes it a second
  time.
- **Amounts are in the smallest unit:** `5000n` is 50.00 EUR. Morning takes only currencies with two decimals here. JPY, ISK, KWD and the others
  give you an error with the code `UNSUPPORTED`, and nothing is issued.

A shop needs no more than this. The two parts below are for many
sellers who each have a login of their own at the provider.

## Verified issuer credential connections

`@openprim/invoicing/issuers` stores encrypted, immutable provider-credential
versions and exposes only safe connection metadata. The authenticated host derives an
`InvoiceIssuerScope.ownerRef` for its platform or seller. Do not accept that scope from
browser JSON as authorization. Exact owner predicates protect all reads and mutations.

Call `connectInvoiceIssuer` with a real database handle, explicit active-key keyring,
read-only `InvoiceIssuerVerifier`, operation ID, credentials and supported currencies/
languages. Provider verification runs outside the write transaction. Reusing an operation
requires the same original request, including its credentials; it does not call the provider
again or reactivate a disabled connection. A new credential pair requires a new operation.

The caller supplies a canonical Base64-encoded32-byte AES key for every configured key ID.
Keys remain runtime secrets and never appear in the connection table or public DTO. Keep
historical keys available while their connections/documents are in use. Rotation changes
the active key for new versions only; missing historical keys fail explicitly. The existing
util encryption helper protects a versioned envelope bound to its original issuer, owner,
provider, request and verification time, preventing a valid ciphertext from being moved to
another owner/version. There is no public plaintext credential getter.

`getInvoiceIssuer` and `listInvoiceIssuers` return owner-scoped connection facts.
`setInvoiceIssuerActive` requires an active `@openprim/db` transaction and changes only
that connection's availability, not its credential version or verification history.
Run `pushSchema` with the exported `invoiceIssuersSchema` in the host's normal
migration process. Repeated setup preserves every original version.

`morningVerifier` from `@openprim/invoicing/morning` performs the existing
Morning token exchange and discards its token. It never creates a test invoice. Its safe
credential reference identifies the authenticated API user without publishing the user or
token. This verifies credential access only, not legal business identity, tax registration,
currency support or country coverage. Configure and validate those responsibilities separately.

Existing `issueInvoice`, payment-evidence and provider behavior are preserved. Issuer
connections alone do not make arbitrary order data a compliant invoice or credit note.
Document-source mapping, immutable request identity and external reconciliation remain
separate integration contracts. Handle typed `InvoiceIssuerError` structurally and keep
credentials, key material and unfiltered provider failures out of logs and API responses.

## Source-bound documents

The optional `@openprim/invoicing/documents` entrypoint prepares an immutable
source document against an exact verified issuer version, then delegates issuance to the
existing `issueInvoice` protocol. Register `invoiceDocumentsSchema` and apply the issuer
migration before `pushSchema`. Existing issued IDs and claims are preserved.

Authenticated order/marketplace composition derives `InvoiceIssuerScope` and validates the
actual sale/refund source before `prepareInvoiceDocument`. The generic document module does
not own orders or decide tax jurisdiction. It verifies exact copied document content,
explicit currency/language, inclusive/exempt/zero-rated line totals, payment evidence and
credit-note principal limits. A changed issuer or payload cannot reuse the same owner/source
identity. Amounts remain bigint; provider-specific supported precision is checked before I/O.

`issuePreparedInvoiceDocument` uses the original connection's encrypted credentials and
single-winner root claim. Credentials never appear in public views. A verified pre-provider
configuration failure may release an uncalled claim; any exception after invoking the
provider remains uncertain. Retry cannot create another document merely because the local
response was lost. Current issuer deactivation blocks new calls but does not erase an
already-issued document or prevent safe read-only recovery using its original version.

For an uncertain outcome, `reconcilePreparedInvoiceDocument` requires an actual read-only
provider adapter returning a matching original key, document type, currency, total and
verified receipt. No configured reader means an explicit reconciliation-unavailable error,
not a second creation request. A late original response cannot overwrite a recorded recovery
receipt. Provider messages and unsafe result URLs are not exposed through the modern result.

The supplied Morning adapter supports issuance and credential verification. This capability
does not invent an undocumented Morning search API or claim live credentials have been
verified for this example. Native tests use a clearly identified fixture provider that
stores actual receipt rows and reads them back. Production adapters require their own
source/identity/legal configuration and tested read-only reconciliation support.

Seller/customer authorization remains in authenticated source composition. Owner-scoped
get/list return document metadata and a validated HTTPS receipt URL, not customer/bank
fields, encryption metadata or provider credentials. Credit notes remain reserved against
the original issued principal even while a provider outcome is unknown. Processing them is
not proof that an unrelated payment refund occurred. The consuming finance adapter must
supply and validate that actual source.

## Read an original Morning document after a lost response

Import `morningReader` from `@openprim/invoicing/morning/read` and
supply an explicit HTTPS API base plus the supported currencies' minor-unit digits. Pass it
as `InvoiceDocumentRuntime.provider.reader`. It authenticates the original issuer, searches for the
document with the original key and retrieves it again before returning the existing native
reconciliation result. It never issues a document or picks a candidate from an
incomplete/ambiguous search.

```ts
const reader = createMorningDocumentReader({
  baseUrl: 'https://sandbox.d.greeninvoice.co.il/api/v1',
  minorUnitDigits: { USD: 2, EUR: 2 },
  pageSize: 50,
  maxPages: 4,
})
```

The key of a document is in its remarks, which Morning prints on the document. Morning can't search
for remarks, so the reader looks through all documents of the same type from the day before the
request to the day after. If you issue more than `pageSize` × `maxPages` of them in three days (200
unless you set it), the answer stays `unknown`, and nothing is issued again. Set `pageSize: 100` and
`maxPages: 20` for up to 2000. If you call `reader.read` yourself, pass `requestedAt`, the time you
asked for the document. Documents of earlier versions have the key as their description too, and are
found by it. Numeric provider amounts are checked from their original JSON lexemes through native
parse-with-source and the existing exact decimal parser. Missing runtime support is an error,
not a rounding fallback. This leaf declares its decimal dependency separately from the original
issuance entry. Error codes are available through the structural `isMorningDocumentReadError`.

This is provider observation, not external sandbox acceptance, legal tax validation or evidence
that the provider supports a document language chosen by the storefront. Declare actual issuer
capabilities independently; the referenced Morning schema currently documents Hebrew/English.
