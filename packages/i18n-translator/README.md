# @openprim/i18n-translator

It translates the texts of your products, posts or other records with an AI model that you pick. When an original changes, it does that translation again, and what a person wrote by hand stays.

More on the package page: [openprim.net/packages/i18n-translator](https://openprim.net/packages/i18n-translator)

```sh
npm install @openprim/i18n-translator @openprim/ai drizzle-orm
```

```ts
import { makeGoogleAdapter } from '@openprim/ai/google'
import { translateTexts } from '@openprim/i18n-translator'

declare const apiKey: string // from your secret store

const { fields } = await translateTexts({
  sourceLocale: 'en',
  targetLocale: 'de',
  fields: { title: 'Oak table', body: 'Seats six.' },
  fallbackChain: [{ adapter: makeGoogleAdapter({ apiKey }), model: 'your-model-id' }],
  instructions: 'A furniture shop. Address the reader as "du".',
})
```

`translateTexts` hands you the translations. `translateEntity` translates a record and saves the result with [`@openprim/i18n-content`](https://www.npmjs.com/package/@openprim/i18n-content). To keep all of them current, call `translateOutdated` from a timer:

```ts
import { translateOutdated } from '@openprim/i18n-translator'

await translateOutdated(db, {
  fallbackChain,
  source: {
    async getSourceText({ entityId }) {
      const { title, body } = await readPost(entityId)
      return { locale: 'en', fields: { title, body } }
    },
  },
}) // { translated: 12, failed: 0 }
```

It translates again what `sourceChanged` marked as out of date, up to 100 fields per call. What somebody wrote by hand stays. A translation that failed keeps its older text, and is tried again after five minutes, then after ten, twenty and so on, and at least once a day. When all your providers are down, or three records in a row fail, the call ends early and leaves the rest for the next one. A record that has no translation yet needs `translateEntity` first. With `limit` a call does less, for example when your Worker may send only a few queries per request.

A translation is a text from outside, like one that a visitor typed. Escape it, or clean it if it is HTML, before you put it into a page.

You pick the model and bring the API key. The first entry of `fallbackChain` is asked first, and the next one when it can't answer or its answer can't be read. Have someone read the important texts before you publish them.
