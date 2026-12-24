---
"@openprim/invoicing": minor
---

Morning documents are for currencies with two decimals, such as ILS, EUR and USD.

| Before | After |
| --- | --- |
| `issueInvoice(db, new MorningProvider(), credentials, { currency: 'JPY', … })`, and the same with ISK, KWD and every other currency without two decimals | `{ ok: false, error: { code: 'UNSUPPORTED', issued: 'no' } }`, and nothing is issued |

**Did you send documents in such a currency? Compare them with their orders:** the amount was sent in hundredths.
