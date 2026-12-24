# @openprim/fields-react

React editors for custom fields and content blocks.

More on the package page: [openprim.net/packages/fields-react](https://openprim.net/packages/fields-react)

```sh
npm install @openprim/fields-react react react-dom
```

```tsx
import { useState } from 'react'
import type { FieldGroup, RuntimeFieldValueMap } from '@openprim/fields'
import { CompleteFieldValuesEditor } from '@openprim/fields-react'

export function ProductFields(props: {
  group: FieldGroup
  values: RuntimeFieldValueMap
  save: (values: RuntimeFieldValueMap) => Promise<void>
}) {
  const [values, setValues] = useState(props.values)
  return (
    <form onSubmit={(event) => { event.preventDefault(); void props.save(values) }}>
      <CompleteFieldValuesEditor legend={props.group.title} fields={props.group.fields} value={values} onChange={setValues} />
      <button>Save</button>
    </form>
  )
}
```

`FieldGroupDefinitionBuilder` lets people define the fields, and `BlockDocumentEditor` edits content blocks. [`@openprim/fields`](https://www.npmjs.com/package/@openprim/fields) stores the values: call its `setValues` on your server, which checks them.
