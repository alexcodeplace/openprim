---
"@openprim/forms": minor
"@openprim/forms-react": minor
---

A form works before JavaScript is there, and without it. `FormRenderer` uses the controls of the browser, sends the form to `action` when there is no script, and shows what `readBack` brings back. `handleForms` takes such a form at the same address and goes to `thanks`, or back to the form.

A message that is sent twice is saved once, and the answer of a captcha arrives with the form. Errors keep their `code`, `status` and `fields`, and show at their field. What `readBack` gives names its `form`, so `FormRenderer` shows it only there when a page has several.

| Before | After |
|---|---|
| `<FormRenderer renderToken={token} />` | `<FormRenderer token={token} />`, with everything that `formToken(form, secret)` gave |
| `submit(formId, data, renderToken)`, also in a `SubmitFn` of your own and in `useFormSubmit` | `submit(formId, data)`. The token is in `data` as `_renderToken` and `_key` |
| `receiveForm(request, { …, challengeToken })` | `antispam: { challenge, challengeField: 'cf-turnstile-response' }` in the form. `receiveForm` finds the answer itself |
| `FormsClientError`, `isFormsClientError` from `@openprim/forms-react` | gone. `error` is what your client threw: from `httpForms` an `HttpError` of `@openprim/util/calls/browser` |
| `useSubmissions(client, formId, { cursor })` | `initialData`, the first page that your server has loaded |
| `remove` of `useSubmissions` takes the message away at once, and brings it back when that fails | it goes when the server has deleted it |
| a choice in `FormRenderer` opens with `getByRole('combobox')` and `getByRole('option')` in a test | it is a `<select>` of the browser: `selectOptions` |
