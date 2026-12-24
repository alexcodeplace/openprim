---
"@openprim/forms": minor
"@openprim/forms-react": minor
---

Forms come with their route and their client:

- `handleForms(request, { db, origin, actor, forms, secret, visitorLimit, thanks })` from `@openprim/forms/http` takes in the forms of visitors, and lists and deletes messages for those who have the rights `forms.read` and `forms.delete`. `onMessage` hears of every message that is saved.
- `httpForms('/api/forms')` from `@openprim/forms-react` is the `client` for `SubmissionsTable`, and its `submit` is for `FormRenderer`. A client of your own works as before.
