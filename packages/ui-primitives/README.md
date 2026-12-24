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

To let people choose, put `<ColorModeToggle />` on the page, and `colorModeScript` into the head. The browser remembers it, and the page never flashes in the other colors:

```astro
---
import { colorModeScript } from '@openprim/ui-tokens'
import ColorMode from '../components/ColorMode'
---
<head>
  <script is:inline set:html={colorModeScript}></script>
</head>
<body>
  <ColorMode client:load />
</body>
```

```ts
// src/components/ColorMode.ts
export { ColorModeToggle as default } from '@openprim/ui-primitives'
```

In Astro, give `client:load` and the like a file of your own, as here. Straight from the package, the page loads all components with it.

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
- `required` puts a star at the label, and screen readers say it. When something is missing, your server says so, or you pass `error`.
- `Field` puts the same texts around an `Input`, a `Textarea` or a control of your own. In your control, `useFieldControl()` has the ID and the rest.

## Pick from a long list

People type, and a `Combobox` finds. Pass all `options`, or a function that asks your server:

```tsx
const [authors, setAuthors] = useState<ComboboxOption[]>([])

<Combobox
  label="Authors"
  multiple
  load={({ query, cursor, signal }) => api.get('/authors', { query: { query, cursor }, signal })}
  value={authors}
  onValueChange={setAuthors}
/>
```

- An option is `{ value, label, description? }`, and your server sends pages of `{ items, nextCursor }`. You get back the whole option, with everything that you put into it.
- Without `multiple` you get one option, or `null`.
- It asks once somebody stops typing, and drops late answers. The next page comes with "Show more" or with the arrow key at the end.

## A form that saves

```tsx
import { Button, Field, Form, Input } from '@openprim/ui-primitives'

export function Profile() {
  return (
    <Form done="Profile saved" onSubmit={(data) => api.put('/profile', { name: data.get('name') })}>
      <Field label="Name" name="name">
        <Input />
      </Field>
      <Button type="submit" tone="accent">Save</Button>
    </Form>
  )
}
```

- `data` has the values by their names. If you hold them in state, leave it out.
- While it saves, the button waits, and nothing is sent twice.
- What your `onSubmit` throws stands in the form. An error with `fields: [{ field, message }]`, as `httpJson` of `@openprim/util` throws it, goes to the field with that name, and the first one gets the focus.

## Buttons that wait or ask

Give a `Button` a function that returns a promise. It is busy until that ends, and ignores more clicks. `done` is the message when it has worked, and an error shows as a message, too. Put a `ToastProvider` around your app for them.

```tsx
<Button done="Entry moved to the trash" onClick={() => api.post(`/entries/${id}/trash`)}>
  Move to the trash
</Button>

<ConfirmButton
  question="Delete this entry for good?"
  description="You can't get it back."
  done="Entry deleted"
  onConfirm={() => api.delete(`/entries/${id}`)}
>
  Delete
</ConfirmButton>
```

`ConfirmButton` asks first. Its dialog stays open with the error when it fails. When the button is gone with the row that it deleted, the keyboard goes
on at the next row, or at the one before. For another place, such as the heading of the list, pass its ref: `focusAfter={heading}`.

## Who shows an error

Every error shows up once. You decide where:

- **Your screen,** when it uses the `error` of one of our hooks: `const { submit, error } = useSubmitReview(client)`. Then a `Button` says nothing more, and a `Form` adds only the texts at its fields.
- **The `Button`, `ConfirmButton` or `Form`,** when your screen does not use `error`. Give it the promise: `onClick={() => submit(review)}`.
- **The browser,** when neither can: a button of your own, or a `Button` without a `ToastProvider`. It reports the error like any other that nobody caught, so your error tracking hears of it.

```tsx
/** The button shows the error. */
function Send({ review }: { review: SubmitReviewWire }) {
  const { submit } = useSubmitReview(client)
  return <Button onClick={() => submit(review)}>Send</Button>
}

/** The screen shows it, and the button says nothing more. */
function SendWithText({ review }: { review: SubmitReviewWire }) {
  const { submit, error } = useSubmitReview(client)
  return <><Button onClick={() => submit(review)}>Send</Button>{error && <p role="alert">{error.message}</p>}</>
}
```

- Reading `error` counts as showing it, and so does `{ ...hook }`. Take only what you use.
- A `ConfirmButton` shows the error in its dialog in any case, because the dialog lies above your screen.
- With `done`, give back the promise. After `onClick={() => void save()}` the button says at once that it has worked.
- The payment hooks and the cart of `@openprim/commerce-cart-react` do not take part yet. With their `error` on your screen, write `onClick={() => { setQty(id, 2).catch(() => {}) }}`.

## Load something and show it

`QueryBoundary` shows a gray block while something loads, the error with "Try again", and then your data. It takes what `useLoad` and `useList` of [`@openprim/util/react`](https://www.npmjs.com/package/@openprim/util) give back, the list hooks of our packages, and `useQuery` of TanStack Query.

```tsx
import { useList, type Page } from '@openprim/util/react'
import { QueryBoundary } from '@openprim/ui-primitives'

export function Orders() {
  const orders = useList(({ cursor, signal }) => api.get<Page<Order>>('/orders', { query: { cursor }, signal }))
  return (
    <QueryBoundary query={orders} title="Orders" empty="No orders yet.">
      {(items) => <ul>{items.map((order) => <li key={order.id}>{order.number}</li>)}</ul>}
    </QueryBoundary>
  )
}
```

A list with a next page gets the button "Show more". Old data stays while it loads again, also when that fails. `texts` has the words for another language.

## Tables

```tsx
import { DataTable } from '@openprim/ui-primitives'

<DataTable
  caption="Errors"
  rows={errors}
  rowId="code"
  columns={[
    { id: 'code', header: 'Code' },
    { id: 'status', header: 'HTTP status', cell: ({ status }) => status ?? 'None' },
    { id: 'when', header: 'What happened' },
  ]}
  sortable
  search="Search errors"
  pageSize={20}
/>
```

- A column shows the property with its name. `cell` shows something else.
- `rowId` is the property that is different in every row. Without it, that is `id`.
- Pass `query={orders}` instead of `rows`, and the table shows waiting, errors and the next page itself.
- `selection={{ onSelectionChange }}` puts a box in front of every row, and `resizable` lets people change the width of columns.
- When your server sorts, searches or cuts the pages, say so: `sortable={{ manual: true, sort, onSortChange }}`, `search={{ manual: true, onSubmit }}`, `pagination={{ page, pageCount, onPageChange }}`.

## Calendar

```tsx
const [range, setRange] = useState<DateRange>()

<Calendar mode="range" value={range} onValueChange={setRange} />
```

The first click starts the range, the second ends it, and the next one starts again. `mode="multiple"` gives a list of days, and without a `mode` you get one.

## Your language

Every text that a component brings along can be yours: `texts` on `QueryBoundary`, `DataTable`, `Combobox`, `Pagination`, `Calendar`, `ToastProvider`,
`DashboardShell`, `ColorModeToggle` and `PalettePicker`. Give only the ones that you want to change:

```tsx
<Calendar texts={{ today: 'Heute', selected: 'ausgewählt', previousMonth: 'Voriger Monat', nextMonth: 'Nächster Monat' }} />
<DataTable caption="Bestellungen" rows={orders} columns={columns} texts={{ results: (count) => `${count} Treffer`, empty: 'Nichts gefunden.' }} />
```

The calendar takes the names of days and months from the browser, in the language of the page: `<html lang="de">`. `locale` sets another one. An error of
your server shows in its own words. For one that has none, `Button`, `ConfirmButton` and `Form` have `failed`.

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
