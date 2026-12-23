---
"@openprim/tax": minor
---

Tax for a checkout, by country, state and product category. Three new import paths, and nothing that exists changes:

- `@openprim/tax/calculator`: the one function a checkout asks for tax. `calculateTax` checks the question and the answer, and `splitRefund` splits a refund into price and tax with the numbers of the sale.
- `@openprim/tax/own-rates`: `ownRates([...])` from rates you keep yourself, with states, reduced rates, start dates and several taxes at once, such as GST and QST. A place nobody configured is an error, never a silent zero. `knownRates` has the Israeli, German and French rates.
- `@openprim/tax/stripe`: `stripeTax({ secretKey })` calculates with Stripe Tax, reports the sale after the payment and reverses it on refunds, whoever takes the payment. When Stripe is not available, it fails with a retryable error.
