# @openprim/consent

Reads what a visitor agreed to, and says whether it still counts. The server and the browser get the same answer, so analytics load only after a yes. [`@openprim/consent-react`](https://www.npmjs.com/package/@openprim/consent-react) has the cookie banner.

More on the package page: [openprim.net/packages/consent](https://openprim.net/packages/consent)

```sh
npm install @openprim/consent
```

```ts
import { isConsentCurrent, parseConsent } from '@openprim/consent'

/** `stored` is the JSON that your app keeps, for example in a cookie. */
export function mayLoadAnalytics(stored: string): boolean {
  let value: unknown
  try {
    value = JSON.parse(stored)
  } catch {
    return false
  }
  const consent = parseConsent(value)
  return consent !== null && isConsentCurrent(consent, { version: '2026-01' }) && consent.categories.analytics
}
```

The state is `{ categories, recordedAt, version }`. The categories are `necessary`, `analytics`, `marketing` and `preferences`.

| Call | Result |
| --- | --- |
| `parseConsent(value)` | The state, or `null` when it can't be read. A category is on only when it is `true`, and `necessary` always is |
| `defaultConsent({ version, now })` | The state with only `necessary` on. Both options can be left out |
| `isConsentCurrent(state, { version, maxAgeMonths, now })` | Whether the choice still counts: for the same `version`, not from the future, and at most `maxAgeMonths` old. That is 12 when you leave it out, and with `Infinity` a choice never gets too old |

Change `version` when you use cookies for something new. The old choice doesn't count then, and your visitors are asked again.

This package doesn't load or block scripts, and it keeps no record of who agreed. Your app does that with the answer.

## A draft of a privacy policy

```ts
import { generatePrivacyPolicy } from '@openprim/consent/policy'

const markdown = generatePrivacyPolicy({
  siteName: 'Example Shop',
  contactEmail: 'privacy@example.com',
  dataCollected: ['Your name and address, to send your order'],
  cookies: [{ name: 'session', purpose: 'Keeps you signed in', durationDays: 7 }],
})
```

It is a text to start from, and no legal advice. What you pass goes into the Markdown as it is.
