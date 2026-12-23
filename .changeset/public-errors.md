---
"@openprim/util": minor
"@openprim/affiliate": patch
"@openprim/audit": patch
"@openprim/auth": patch
"@openprim/billing": patch
"@openprim/commerce-cart": patch
"@openprim/commerce-catalog": patch
"@openprim/commerce-checkout": patch
"@openprim/commerce-fulfillment": patch
"@openprim/commerce-inventory": patch
"@openprim/commerce-marketplace": patch
"@openprim/commerce-orders": patch
"@openprim/commerce-promotions": patch
"@openprim/commerce-reviews": patch
"@openprim/fields": patch
"@openprim/inventory": patch
"@openprim/invoicing": patch
"@openprim/ledger": patch
"@openprim/menus": patch
"@openprim/metering": patch
"@openprim/notifications": patch
"@openprim/record-store": patch
"@openprim/tax": patch
"@openprim/tenancy": patch
"@openprim/uploads": patch
---

One place turns our errors into answers for your visitors:

```ts
import { errorResponse } from '@openprim/util/errors'

app.onError((error) => errorResponse(error, texts))
```

- Every answer has the same shape: `{ error: { code, message, fields: [{ field, code, message }] } }`.
- `texts` is your own list from code to text. Visitors never read our messages.
- Each error that a visitor may know about has its status now. Everything else is a 500 without details.
- `publicError(error)` gives you the code, the status and the fields if you write the answer yourself.

Your own checks, such as `isOrderNotFoundError`, work as before.
