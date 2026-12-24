# What a visitor agreed to

`@openprim/consent` reads and checks a visitor's choice about cookies, on the server and in the browser. `@openprim/consent-react` asks for it.

## Why

Both were a part of the CMS packages: a shop that needed a cookie banner installed `@openprim/content-react`, and with it an editor. Nothing about consent needs content.

## `@openprim/consent`

No dependencies. `ConsentState` is `{ categories, recordedAt, version }`, and the categories are `necessary`, `analytics`, `marketing` and `preferences`.

| Call | Result |
| --- | --- |
| `parseConsent(value)` | The state, or null when it can't be read. A category is on only when it is `true`, and `necessary` always is |
| `defaultConsent({ version?, now? })` | Only `necessary` |
| `isConsentCurrent(state, { version, maxAgeMonths?, now? })` | Whether the choice still counts: the same version, not from the future, and at most `maxAgeMonths` (12) old. With `Infinity` it never gets too old; with `NaN`, zero or a negative number no choice counts |

`isConsentCurrent` was inside the React hook. A server that decides whether to load analytics needs the same answer.

`@openprim/consent/policy` has `generatePrivacyPolicy(input)`, a draft in Markdown to start from. It is no legal advice.

## `@openprim/consent-react`

`useConsent`, `ConsentBanner`, `createLocalStorageConsentStorage` and the types, from `@openprim/content-react/consent`, with three changes: what "Accept all" grants, where a reopened banner starts, and a legend that `labels` can replace. It depends on `@openprim/consent`, and React is a peer.

- Nothing is read while rendering on a server. `ready` is false until the browser has read the choice, so analytics never load before it.
- Storage that fails counts as no choice. The banner shows, and nothing throws. When a new choice can't be saved, it counts until the page is left.
- "Reject all" is a button next to "Accept all".
- "Accept all" grants only the categories that the banner shows. A hidden one is saved as false, also by "Save preferences". `acceptAll(shown?)` of `useConsent` takes the categories that were shown, and grants all of them when the list is left out.
- A banner that is reopened with `open` starts from the stored choice, also when that is read after the first render. Clicks that were not saved are forgotten when it closes.
- `labels.legend` replaces the legend of the checkboxes.
- `policyHref` is shown only for relative, `http`, `https` and `mailto` addresses.

## What moves

`@openprim/content/privacy` and `@openprim/content-react/consent` are gone, without a replacement under the old names. The key in `localStorage` stays `openprim-consent`, so nobody is asked again.

## Not included

- Loading and blocking scripts. The app does that with the answer.
- A record of consent on the server.
- Finding out which law applies.
