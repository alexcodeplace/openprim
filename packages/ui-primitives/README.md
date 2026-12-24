# OpenPrim UI primitives

Accessible React components you can theme, from buttons to data tables.

More on the package page: [openprim.net/packages/ui-primitives](https://openprim.net/packages/ui-primitives)

```sh
npm install @openprim/ui-primitives react react-dom
```

The styles are for [Tailwind](https://tailwindcss.com) 4. Add one line to the CSS file of your app, after Tailwind:

```css
@import 'tailwindcss';
@import '@openprim/ui-primitives/styles.css';
```

Everything comes from the main path, and your bundler takes only what you use:

```tsx
import { Button } from '@openprim/ui-primitives'

export function SaveButton() {
  return <Button tone="accent">Save</Button>
}
```

## Your own colors

Set them in your CSS. The buttons, lists and tabs make their shades from them, and they stay readable.

```css
:root {
  --openprim-color-accent: #b5461f;
  --openprim-color-accent-fg: #ffffff;
}
```

Pages follow the light or dark setting of the system. `<html data-mode="light">` or `<html data-mode="dark">` decides it. For a color that differs between the two, write `light-dark(#0e5a52, #7fd6c2)`. All names are in the README of [`@openprim/ui-tokens`](https://www.npmjs.com/package/@openprim/ui-tokens).

A `className` on a `Button` or a `DialogContent` wins over its own looks: `<Button className="rounded-full">`.

## Fields

A control with choices takes its label, its choices, a hint and an error. It needs nothing around it.

```tsx
import { useState } from 'react'
import { Checkbox, CheckboxGroup, Field, Input, RadioGroup, Select } from '@openprim/ui-primitives'

const PLANS = [
  { value: 'free', label: 'Free' },
  { value: 'pro', label: 'Pro', description: 'With support by email.' },
]
const PAGES = [{ value: '', label: 'Latest articles' }, { value: 'about', label: 'About us' }]
const NEWS = [{ value: 'offers', label: 'Offers' }, { value: 'tips', label: 'Tips' }]

export function Settings() {
  const [name, setName] = useState('')
  const [home, setHome] = useState('')
  const [plan, setPlan] = useState('free')
  const [news, setNews] = useState<string[]>([])
  const [terms, setTerms] = useState(false)
  return (
    <>
      <Field label="Name" hint="Shown to visitors." required>
        <Input value={name} onValueChange={setName} />
      </Field>
      <Select label="Home page" options={PAGES} value={home} onValueChange={setHome} />
      <RadioGroup label="Plan" options={PLANS} value={plan} onValueChange={setPlan} />
      <CheckboxGroup label="News" options={NEWS} value={news} onValueChange={setNews} />
      <Checkbox label="I accept the terms" checked={terms} onCheckedChange={setTerms} error={terms ? undefined : 'Please accept the terms.'} />
    </>
  )
}
```

- The IDs, and what screen readers need, come by themselves.
- A value can be a text, also an empty one, or a number. You get back the type of your `options`.
- Give a control a `name`, and a form sends its value.
- `Field` puts the same texts around an `Input`, a `Textarea` or a control of your own. In your control, `useFieldControl()` has the ID and the rest.

## Reading direction

Set `dir="rtl"` on the document, so the direction also applies to menus and dialogs. Pass the same direction to the provider in each React island.

```tsx
import type { ReactNode } from 'react'
import { DirectionProvider } from '@openprim/ui-primitives'

export function Island({ children }: { children: ReactNode }) {
  return <DirectionProvider dir="rtl">{children}</DirectionProvider>
}
```

`useDirection` reads the current direction in a component.

## Next to it

- [`@openprim/ui-editor`](https://www.npmjs.com/package/@openprim/ui-editor) has the text editors.
- [`@openprim/ui-astryx`](https://www.npmjs.com/package/@openprim/ui-astryx) has the Astryx components.
- [`@openprim/ui-tokens`](https://www.npmjs.com/package/@openprim/ui-tokens) has the colors and sizes. It comes with this package.
