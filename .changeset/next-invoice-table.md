---
"@openprim/invoicing": minor
---

`@openprim/invoicing` makes the table that `issueInvoice` needs: `pushSchema(db)`, or `invoicingSchema` for Drizzle's migrations. If you made `invoice_document` yourself, it keeps its rows. `pushSchema` adds the columns that are missing, and throws when the table doesn't fit: `idempotency_key` has to be unique.
