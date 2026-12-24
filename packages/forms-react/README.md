# @openprim/forms-react

Show a form and its submissions in React.

More on the package page: [openprim.net/packages/forms-react](https://openprim.net/packages/forms-react)

```sh
npm install @openprim/forms-react @openprim/forms react react-dom
```

```tsx
import type { FormDef } from '@openprim/forms'
import { FormRenderer, type SubmitFn } from '@openprim/forms-react'

const contact: FormDef = {
  id: 'contact',
  fields: [
    { name: 'email', type: 'email', label: 'Email', required: true },
    { name: 'message', type: 'textarea', label: 'Message' },
  ],
}

const submit: SubmitFn = async (formId, data, renderToken) => {
  const response = await fetch(`/api/forms/${formId}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ data, renderToken }),
  })
  return response.json()
}

export function Contact({ renderToken }: { renderToken: string }) {
  return <FormRenderer form={contact} submit={submit} renderToken={renderToken} onSuccess={(id) => console.log('stored', id)} />
}
```

`SubmissionsTable` lists what came in, for your admin page. Its `client` has two methods, `list` and `delete`, for two routes of yours that call `listSubmissions` and `deleteSubmission`. On the server, [`@openprim/forms`](https://www.npmjs.com/package/@openprim/forms) validates the form and checks for spam.
