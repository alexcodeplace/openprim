# @openprim/forms-react

Show a form from `@openprim/forms` in React, with the errors of your server at the fields they belong to. `SubmissionsTable` lists what came in, for your admin page.

More on the package page: [openprim.net/packages/forms-react](https://openprim.net/packages/forms-react)

```sh
npm install @openprim/forms-react @openprim/forms react react-dom
```

```tsx
import type { FormDef } from '@openprim/forms'
import type { readBack } from '@openprim/forms/receive'
import { FormRenderer, httpForms } from '@openprim/forms-react'

const contact: FormDef = {
  id: 'contact',
  fields: [
    { name: 'email', type: 'email', label: 'Email', required: true },
    { name: 'message', type: 'textarea', label: 'Message' },
  ],
}

const forms = httpForms('/api/forms')

export function Contact(props: { token: Record<string, string>; back?: ReturnType<typeof readBack> }) {
  return <FormRenderer form={contact} submit={forms.submit} action="/api/forms" {...props} onSuccess={(id) => console.log('stored', id)} />
}
```

- `token` is what `formToken(contact, secret)` gave on your server. With it, a message that is sent twice is saved once.
- `action` is the same address again. Without JavaScript, the browser sends the form there itself.
- `back` is what `readBack(request)` gave on your server: what a visitor without JavaScript typed, and what was wrong. With several forms on a page, give it to each of them. Send its `clearCookie` as a `Set-Cookie` header, so that it shows once.
- A captcha goes between the tags of `FormRenderer`. Name its input in `antispam.challengeField` of the form, and check it on the server with `antispam.challenge`.

An error of the server shows at its field. For a form of your own design, `useFormSubmit(forms.submit)` gives you `submit`, `pending`, `fieldErrors` and `error`.

`SubmissionsTable` lists what came in, for your admin page. Give it `forms` as its `client`. The route behind `/api/forms` is `handleForms` of [`@openprim/forms`](https://www.npmjs.com/package/@openprim/forms), which validates the form and checks for spam. For routes of your own, write a `SubmitFn` and a `SubmissionClient` instead of `httpForms`.

For a list of your own design, `useSubmissions(forms, 'contact', { includeSpam })` gives you `items`, `loading`, `error`, `hasMore`, `loadMore`, `reload` and `remove`.
