---
"@openprim/invoicing": minor
---

Morning documents no longer have your idempotency key as their description. It's only in the remarks now, as before.

`createMorningDocumentReader` still finds a document whose answer was lost. For new documents it looks through the ones of the same type from the days around the request, and for earlier ones it searches the description. **If you issue more than 200 documents of one type in three days, set `pageSize: 100` and `maxPages: 20`.** Otherwise such a document stays `unknown`, and nothing is issued again.

Requests to Morning don't follow redirects. One is an error, like any other answer that isn't a success.

If you call `reader.read` yourself, pass `requestedAt`, the time you asked for the document. `reconcilePreparedInvoiceDocument` does it for you, and passes it to your own readers too.
