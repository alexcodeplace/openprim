---
"@openprim/commerce-marketplace-react": minor
"@openprim/affiliate-react": minor
---

The calls for purchases, sellers and partners throw when they fail, and `error` has the reason, too. So a button that waits for the call knows that it has not worked. You don't have to catch the error when your screen uses `error`. When it does not, your `Button` shows it, or the browser reports it. An answer for somebody who has signed out in the meantime ends as an `AbortError`, which `Button` and `Form` of `@openprim/ui-primitives` leave out.

This is for `usePurchase` and `useSellerSettlement` of `@openprim/commerce-marketplace-react`, and `usePrograms` of `@openprim/affiliate-react`.

| Before | After |
|---|---|
| `const purchase = await commit()`, and `null` when it failed | `await commit()` throws. The same for `prepare`, `cancel`, `apply`, `saveShipping`, `requestPayout`, `cancelPayout`, `mature`, `enroll`, `createLink` and `setLinkActive` |
| `refresh()` | `reload()` |
| `busy` | `pending` |
| `needsRefresh` | `needsReload` |
| `<PurchaseProvider initialResponse={response}>` | `<PurchaseProvider initialData={response}>` |
| `error.message` is the same as `error.code` | it is a text for the person. `error.code` stays as it is |
| a second call of `usePrograms` while one is running gives `null` | it throws, with the code `PROGRAM_BINDING_BUSY` |
