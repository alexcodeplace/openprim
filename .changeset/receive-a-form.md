---
"@openprim/forms": minor
---

Take in a form with one call:

```ts
import { backWithErrors, formToken, receiveForm } from '@openprim/forms/receive'

const hidden = await formToken(form, secret) // the hidden fields, when you render the form
const result = await receiveForm(request, { form, store, secret, ip }) // { ok, value, repeated } or { ok: false, errors, values }
```

It reads a normal post or JSON, checks the trap field and the time, and saves the message with the browser and the page it came from. A double click saves one message. For forms without JavaScript, `backWithErrors` sends the visitor back and `readBack` gives the page what they typed.

`forgetSenders(db, { olderThanDays })` from `/store` removes the address and browser of older messages. `recordSubmission` and `store.record` take an `id`, with which the same message is saved once.
