# OpenPrim UI primitives

Accessible React components you can theme, from buttons to data tables.

More on the package page: [openprim.net/packages/ui-primitives](https://openprim.net/packages/ui-primitives)

```sh
npm install @openprim/ui-primitives react react-dom tailwindcss
```

Add one line to the CSS file of your app, after Tailwind:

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
