# @openprim/consent-react

A cookie banner for React. "Reject all" is a button next to "Accept all", and only the necessary category is on until the visitor chooses.

More on the package page: [openprim.net/packages/consent-react](https://openprim.net/packages/consent-react)

```sh
npm install @openprim/consent-react react react-dom
```

```tsx
import { ConsentBanner } from '@openprim/consent-react'

export function Cookies() {
  return <ConsentBanner version="2026-01" policyHref="/privacy" onChange={({ categories }) => console.log(categories)} />
}
```

The banner shows until the visitor has chosen. They are asked again after 12 months, or your `maxAgeMonths` (`Infinity` for never), and when you change `version`. It comes without styles: give it a `className`, and your own words with `labels`. `policyHref` can be a path or an `http`, `https` or `mailto` address. For any other the link is left out.

## Load analytics after a yes

`useConsent` has the choice of an earlier visit, and `onChange` tells you what the visitor chooses now:

```tsx
import { ConsentBanner, useConsent, type ConsentState } from '@openprim/consent-react'
import { useEffect, useState } from 'react'

export function Cookies({ loadAnalytics }: { loadAnalytics: () => void }) {
  const { consent } = useConsent({ version: '2026-01' })
  const [choice, setChoice] = useState<ConsentState>()
  const allowed = (choice ?? consent)?.categories.analytics === true
  useEffect(() => {
    if (allowed) loadAnalytics()
  }, [allowed, loadAnalytics])
  return <ConsentBanner version="2026-01" onChange={setChoice} />
}
```

Nothing is read while a server renders. `ready` of `useConsent` is false until the browser has read the choice, and `consent` is `null` until then.

"Accept all" is a yes only to the categories that the banner shows. One that you leave out of `categories` is saved as `false`.

For a banner of your own, `useConsent` also has `acceptAll`, `rejectAll` and `save`. When you don't show every category, pass the ones that you show: `acceptAll(['analytics'])`. For a "Manage cookies" link, `open` shows the banner again, with the stored choice filled in: `open={managing || undefined}`, and set `managing` to false in `onChange`.

## When the server needs the choice

The choice is in `localStorage` under `openprim-consent`, which a server can't see. Pass a `storage` that keeps it in a cookie, to the banner and to `useConsent`:

```ts
import type { ConsentStorage } from '@openprim/consent-react'

export const cookieStorage: ConsentStorage = {
  load() {
    const value = document.cookie.split('; ').find((cookie) => cookie.startsWith('consent='))?.slice('consent='.length)
    return value ? decodeURIComponent(value) : null
  },
  save(value) {
    document.cookie = `consent=${encodeURIComponent(value)}; path=/; max-age=31536000; samesite=lax`
  },
}
```

On the server, [`@openprim/consent`](https://www.npmjs.com/package/@openprim/consent) reads the decoded value and says whether it still counts. When storage fails, nothing throws: the choice counts until the page is left, and the visitor is asked again.
