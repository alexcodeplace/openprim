# @openprim/forms-react

Show a form and its submissions in React.

More on the package page: [openprim.net/packages/forms-react](https://openprim.net/packages/forms-react)

```sh
npm install @openprim/forms-react @openprim/forms react react-dom
```

```tsx
import type { FormDef } from '@openprim/forms'
import { FormRenderer, httpForms } from '@openprim/forms-react'

const contact: FormDef = {
  id: 'contact',
  fields: [
    { name: 'email', type: 'email', label: 'Email', required: true },
    { name: 'message', type: 'textarea', label: 'Message' },
  ],
}

const forms = httpForms('/api/forms')

export function Contact({ renderToken }: { renderToken: string }) {
  return <FormRenderer form={contact} submit={forms.submit} renderToken={renderToken} onSuccess={(id) => console.log('stored', id)} />
}
```

`SubmissionsTable` lists what came in, for your admin page. Give it `forms` as its `client`. The route behind `/api/forms` is `handleForms` of [`@openprim/forms`](https://www.npmjs.com/package/@openprim/forms), which validates the form and checks for spam. For routes of your own, write a `SubmitFn` and a `SubmissionClient` instead of `httpForms`.
