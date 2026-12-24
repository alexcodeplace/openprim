# @openprim/fields-react

React forms for the custom fields and content blocks of `@openprim/fields`. There's also a builder with which people define the fields themselves.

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
      <CompleteFieldValuesEditor legend={props.group.title} fields={props.group.fields} value={values} onValueChange={setValues} />
      <button>Save</button>
    </form>
  )
}
```

`FieldGroupDefinitionBuilder` lets people define the fields, and `BlockDocumentEditor` edits content blocks. [`@openprim/fields`](https://www.npmjs.com/package/@openprim/fields) stores the values, and checks them.

`httpFields` loads and saves them through `handleFields` of `@openprim/fields/http`, which is the route on your server:

```ts
import { httpFields } from '@openprim/fields-react'

const fields = httpFields('/api/admin/fields')
const { groups, values, version } = await fields.getValues({ type: 'product', id: 'product-1' })
await fields.setValues({ type: 'product', id: 'product-1' }, { specs: { weight_g: 1150 } }, { version })
```
