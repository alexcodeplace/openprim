# @openprim/ui-astryx

The React components of [Astryx](https://www.npmjs.com/package/@astryxdesign/core), such as buttons, inputs and menus, for apps that also have visitors with an older Firefox or Safari.

More on the package page: [openprim.net/packages/ui-astryx](https://openprim.net/packages/ui-astryx)

```sh
npm install @openprim/ui-astryx @astryxdesign/core react react-dom
```

```tsx
import { Button, installAnchorPositioningFallback } from '@openprim/ui-astryx'
import { useEffect } from 'react'

export function App() {
  useEffect(() => installAnchorPositioningFallback(), [])
  return <Button label="Save" />
}
```

You get everything from `@astryxdesign/core` under its own names. Astryx places its lists and menus with a CSS feature that Firefox before 147 and Safari before 26 don't have. `installAnchorPositioningFallback` places them there, and does nothing in newer browsers.

Set `"moduleResolution": "bundler"` in your `tsconfig.json`, so TypeScript finds the types of Astryx.

Looking for our own components? They are in [`@openprim/ui-primitives`](https://www.npmjs.com/package/@openprim/ui-primitives).
