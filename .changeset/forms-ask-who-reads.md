---
"@openprim/forms": minor
"@openprim/forms-react": minor
"@openprim/db": minor
---

Reading and deleting the messages of a form asks who does it, with the rights `forms.read` and `forms.delete`. Update `@openprim/forms` and `@openprim/db` together.

| Before | After |
|---|---|
| `createDbSubmissionStore(db).list(formId, options)` | `listSubmissions(db, actor, formId, options)` from `@openprim/forms/store` |
| `createDbSubmissionStore(db).get(formId, id)` | `getSubmission(db, actor, formId, id)` |
| `createDbSubmissionStore(db).delete(formId, id)` | `deleteSubmission(db, actor, formId, id, { onChange })` |
| a `SubmissionStore` of your own has `record`, `get`, `list` and `delete` | it only has `record` |
| `nextCursor` is `undefined` at the end of a list | it is `null`, also in what your `SubmissionClient.list` gives to `@openprim/forms-react` |
| a date as the `cursor` | the `nextCursor` of the page before |
| `verifyRenderToken` from `@openprim/forms/antispam` | gone. `checkAntiSpam`, `recordSubmission` and `receiveForm` check the token |
| `SubmissionClient.get` in `@openprim/forms-react` | gone, no part ever called it |

`actor` is `{ userId, capabilities }`, which `auth.require` gives you.
