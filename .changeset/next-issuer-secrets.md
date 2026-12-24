---
"@openprim/invoicing": minor
---

The credentials that `connectInvoiceIssuer` keeps are saved with the name of their key and bound to their connection, as `createSecretBox` of `@openprim/util/crypto` does it. **The ones that you have stay readable with the same keys.**

**Run `pushInvoiceIssuersSchema(db)` once before you deploy.** The table `invoice_issuer_connection` gets the check `invoice_issuer_secret_check` in place of `invoice_issuer_envelope_check`, which refuses the new texts. No row changes. With Drizzle Kit, make a migration: it does the same.

An earlier version can't read what this one saves, so don't let both connect issuers at the same time.
